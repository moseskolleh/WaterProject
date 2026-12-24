/* What the browser's maps promise a reader, whatever is plotted on them: real
 * land, sea and neighbours; every district by its own name on its own ground;
 * no name over another, off the map or read as another marker's; the title
 * above the frame and the key, the notes and the sources under it; a survey
 * framed on its own points; and a light sheet of paper in either theme. Each
 * map is drawn as the page draws it, as a phone does and as a report prints it.
 *
 *     node tests/webapp/maps.mjs
 */
import { withPage } from './harness.mjs';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : '\n     ' + detail}`);
}

/* Runs in the page. Draws every map at `width`, on the report's palette when
 * `print`, and returns what breaks a promise, by map. */
async function faults({ width, print }) {
  const { charts, core: C } = window.GWT;
  const found = {}, names = [], out = { found, names, districts: {}, texts: {} };
  const host = document.createElement('div');
  host.style.cssText = `position:absolute;left:0;top:0;z-index:9999;width:${width}px`;
  document.body.appendChild(host);

  /* a node's box on the screen with its corners turned as it is turned */
  const corners = (node, spare) => {
    const box = node.getBBox(), m = node.getScreenCTM(), s = spare || 0;
    return [[box.x, box.y + s], [box.x + box.width, box.y + s],
      [box.x + box.width, box.y + box.height - s], [box.x, box.y + box.height - s]]
      .map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
  };
  const meet = (one, two, by) => [one, two].every((box) => [0, 1].every((k) => {
    const dx = box[k + 1][0] - box[k][0], dy = box[k + 1][1] - box[k][1], size = Math.hypot(dx, dy) || 1;
    const along = (pts) => pts.map((pt) => (pt[0] * dx + pt[1] * dy) / size);
    const a = along(one), b = along(two);
    return Math.min(Math.max(...a), Math.max(...b)) - Math.max(Math.min(...a), Math.min(...b)) > by;
  }));
  const leaves = (box, frame, by) => box.some(([x, y]) =>
    x < frame.left - by || y < frame.top - by || x > frame.right + by || y > frame.bottom + by);

  const look = async (name, svg, ground) => {
    if (!svg) { found[name] = ['not drawn']; return; }
    await charts.mapReady(svg);
    names.push(name);
    host.appendChild(svg);
    const said = [], sheet = svg.getBoundingClientRect();
    const unit = sheet.width / Number(svg.getAttribute('viewBox').split(' ')[2]);
    const map = svg.querySelector('[data-frame]'), ctm = map.getScreenCTM();
    const [wide, high] = map.getAttribute('data-frame').split(' ').map(Number);
    const frame = { left: ctm.e, top: ctm.f, right: ctm.e + wide * ctm.a, bottom: ctm.f + high * ctm.d };
    const texts = Array.from(svg.querySelectorAll('text')).filter((t) => t.textContent.trim());
    /* the box of a line of type is taller than its letters */
    const boxes = texts.map((t) => corners(t, Number(t.getAttribute('font-size')) * 0.16));

    texts.forEach((t, i) => {
      const onMap = t.hasAttribute('data-name') || t.hasAttribute('data-peg');
      if (leaves(boxes[i], sheet, 1)) said.push(`"${t.textContent}" runs off the page`);
      if (onMap && leaves(boxes[i], frame, 1)) said.push(`"${t.textContent}" runs off the map`);
      for (let j = i + 1; j < texts.length; j++) {
        if (meet(boxes[i], boxes[j], 0.7 * unit)) said.push(`"${t.textContent}" is written over "${texts[j].textContent}"`);
      }
      const seen = Number(t.getAttribute('font-size')) * ctm.a;
      /* on a phone nothing under 8 px, which is as small as can be read there */
      if (!print && seen < (width < 500 ? 8 : 5.9)) {
        said.push(`"${t.textContent}" is ${seen.toFixed(1)} px high`);
      }
    });
    /* the title over the frame, the key and the small print under it */
    texts.forEach((t) => {
      if (map.contains(t) && !t.hasAttribute('data-graticule')) return;
      const box = t.getBoundingClientRect(), title = t.getAttribute('data-title') === 'map';
      if (title ? box.bottom > frame.top + 1 : !t.hasAttribute('data-graticule') &&
          !t.closest('[data-bar]') && box.height < sheet.height / 2 && box.top < frame.bottom &&
          box.bottom > frame.top && box.right > frame.left && box.left < frame.right) {
        said.push(`"${t.textContent}" stands on the map`);
      }
    });
    if (svg.querySelectorAll('[data-title="map"]').length !== 1) said.push('no title');
    /* a name stands off every marker and nearer to its own than to any other,
     * or a line ties it to its own */
    const middle = (box) => [box.x + box.width / 2, box.y + box.height / 2];
    const off = (words, [x, y]) => Math.min(...words.map((box) => Math.hypot(
      Math.max(box[0][0] - x, x - box[1][0], 0), Math.max(box[0][1] - y, y - box[2][1], 0))));
    const nameOf = (t) => t.getAttribute('data-peg') || t.getAttribute('data-name');
    /* a peg says nothing itself, and the labels are written in the pegs' order */
    const pegNames = Array.from(new Set(texts.map((t) => t.getAttribute('data-peg')).filter(Boolean)));
    const marks = Array.from(map.querySelectorAll('[data-marker]')).filter((m) => !m.closest('[data-furniture]'))
      .map((node) => {
        const box = node.getBoundingClientRect(), title = node.querySelector('title');
        const name = node.getAttribute('data-marker') === 'peg' ? pegNames.shift() : title && title.textContent;
        return { name, at: middle(box), reach: box.width / 2 };
      });
    const leaders = Array.from(map.querySelectorAll('line[data-leader], [data-leader] line')).map((line) => {
      const m = line.getScreenCTM(), end = (x, y) => [m.a * x.baseVal.value + m.e, m.d * y.baseVal.value + m.f];
      return { name: line.closest('[data-leader]').getAttribute('data-leader'),
        from: end(line.x1, line.y1), to: end(line.x2, line.y2) };
    });
    marks.filter((mark) => mark.name).forEach((own) => {
      const words = boxes.filter((_, i) => nameOf(texts[i]) === own.name);
      if (!words.length) return;
      const near = off(words, own.at), others = marks.filter((mark) => mark !== own);
      if (near < own.reach * 0.6) said.push(`"${own.name}" covers its own marker`);
      if (others.some((mark) => off(words, mark.at) === 0)) said.push(`"${own.name}" is written over a marker`);
      const tied = leaders.some((line) => line.name === own.name && off(words, line.to) < 3 * ctm.a &&
        Math.hypot(line.from[0] - own.at[0], line.from[1] - own.at[1]) < own.reach + 5 * ctm.a);
      if (!tied && others.some((mark) => off(words, mark.at) <= near)) {
        said.push(`"${own.name}" is read as another marker's`);
      }
    });
    /* the scale, the north arrow and the inset, and what they may not cover */
    const plates = Array.from(svg.querySelectorAll('[data-furniture]'));
    /* "25" beside "50 km" was read as 2550 km */
    const numbers = Array.from(svg.querySelectorAll('[data-furniture="scale"] text')).map((t) => t.getBoundingClientRect())
      .sort((a, b) => a.left - b.left);
    if (numbers.some((box, k) => k && box.left - numbers[k - 1].right < 3)) said.push('the numbers of the scale run together');
    ['scale', 'north'].forEach((kind) => {
      if (!plates.some((plate) => plate.getAttribute('data-furniture') === kind)) said.push('no ' + kind);
    });
    plates.forEach((plate) => {
      /* the plate itself: what the inset cuts off is still in its group's box,
       * and the shape it is cut to is drawn nowhere */
      const card = Array.from(plate.querySelectorAll('rect')).find((rect) => !rect.closest('clipPath'));
      const over = corners(card), kind = plate.getAttribute('data-furniture');
      if (leaves(over, frame, 1)) said.push('the ' + kind + ' runs off the map');
      map.querySelectorAll('[data-marker]').forEach((mark) => {
        if (plate.contains(mark)) return;
        const at = mark.getBoundingClientRect(), x = at.x + at.width / 2, y = at.y + at.height / 2;
        const box = card.getBoundingClientRect();
        if (x > box.left && x < box.right && y > box.top && y < box.bottom) {
          said.push('the ' + kind + ' covers ' + (mark.textContent || 'a marker'));
        }
      });
      /* the name of the country stands over its border on the thumbnail */
      const small = plate.querySelector('[data-ground="country"]');
      if (small && Number(plate.querySelector('text').getAttribute('y')) + 1 > small.getBBox().y) {
        said.push('the name on the inset is written over the border');
      }
    });

    const degrees = (map.getAttribute('data-box') || '').split(' ').map(Number);
    const placeOf = (node) => {
      const at = node.getBoundingClientRect();
      return [degrees[0] + (at.x + at.width / 2 - frame.left) / (frame.right - frame.left) * (degrees[2] - degrees[0]),
        degrees[3] - (at.y + at.height / 2 - frame.top) / (frame.bottom - frame.top) * (degrees[3] - degrees[1])];
    };
    if (ground) {
      /* the shades of the coverage map are the data, so it has no relief */
      const relief = svg.querySelectorAll('image[data-relief]').length;
      if (!relief !== /^coverage/.test(name)) said.push(relief + ' pictures of the relief');
      if (!svg.querySelector('[data-ground="coast"], [data-ground="land"]')) said.push('no land');
      /* a district is named on its own ground, or beside the country with a
       * leader: on a neighbour's ground the name would claim it */
      const named = Array.from(svg.querySelectorAll('[data-kind="district"]'));
      out.districts[name] = named.map((t) => t.getAttribute('data-name'));
      named.forEach((t) => {
        const [lon, lat] = placeOf(t), under = C.districtOfPoint(lat, lon), own = t.getAttribute('data-name');
        if (under && under !== own) said.push(`"${own}" is written on ${under}`);
      });
    }
    /* Guinea lies north of Sierra Leone and Liberia south east of it */
    svg.querySelectorAll('[data-kind="country"]').forEach((t) => {
      const [lon, lat] = placeOf(t), text = t.getAttribute('data-name');
      if (text === 'GUINEA' ? lat < 8.55 : text === 'LIBERIA' && lat > 8.35) {
        said.push(`${text} is written at ${lat.toFixed(2)} north, ${(-lon).toFixed(2)} west`);
      }
    });
    out.texts[name] = texts.map((t) => t.textContent).join(' | ');
    if (/Republic of Sierra Leone/i.test(out.texts[name])) said.push('a place called the Republic of Sierra Leone');
    if (/geoBoundaries/i.test(out.texts[name])) said.push('a source that is no longer used');
    if (said.length) found[name] = said;
    svg.remove();
  };

  const peg = (label, easting, northing, value, more) =>
    Object.assign({ label, easting, northing, value, kind: 'VES point' }, more);
  const surface = (points, extra) => Object.assign({ title: 'Depth to bedrock', cmap: 'YlOrBr',
    cbar_label: 'Depth to bedrock (m)' }, C.interpolatedMapData(points, {}), extra);
  /* scored pegs, the first of them recommended */
  const target = (points) => charts.suitabilityMap({ title: 'Drill-target suitability', cmap: 'RdYlGn', grid: null,
    tie_note: '', note: '', levels: C.linspace(0, 100, 11), cbar_label: 'Drilling suitability', legend: [],
    extent: C.mapExtent(points), points: points.map((point, k) => {
      const place = k ? '' : `\nGood suitability\nE ${point.easting}  N ${point.northing}`;
      const short = `${point.label}\nRank ${k + 1}, weighted ${point.value}`;
      return Object.assign({}, point, { recommended: !k, rank: k + 1, compact_text: short + place,
        text: short + (place || '\nGood suitability') });
    }) }, { zone: 28, width });
  const soundings = (points) => points.map(({ label, easting, northing }, k) => Object.assign(
    { label, kind: k ? 'VES point' : 'recommended point' }, C.utmToGeographic(easting, northing, 28)));
  const survey = (points) => charts.studyAreaMap({ width, window: local, site: null, points: soundings(points) });
  const rokel = { lon: -13.0917, lat: 8.3667, label: 'Rokel' };
  const local = Object.assign({ radiusKm: 40, exact: true }, rokel);
  const chiefdoms = C.geoLayers().chiefdomBoundaries.features, districtOf = C.loadChiefdomDistrict();
  const shade = {};
  chiefdoms.forEach((f, i) => { shade[f.properties.name] = i % 23 ? 90 * Math.pow(1.05, (i * 37) % 80) : null; });
  const coverage = (by, borders) => charts.choropleth({ features: chiefdoms, name: (f) => f.properties.name,
    value: by, classes: C.loadServiceClasses(), borders, title: 'People per functional water point (2026)',
    legendTitle: 'People per functional water point', width });

  if (print) charts.usePrintPalette(true);
  try {
    await look('location map', charts.siteMap({ title: 'Location map - Rokel, Western Area Rural District', width,
      site: rokel, home: { name: 'Western Area Rural', districts: ['western area rural'] } }), true);
    await look('location map without a position', charts.siteMap({ title: 'Location map - Western Area', width,
      site: null, home: { name: 'Western Area', districts: ['western area rural', 'western area urban'] } }), true);
    await look('study area', charts.studyAreaMap({ window: local, width, site: rokel, points: [
      { lon: -13.10, lat: 8.375, label: 'VES A', kind: 'recommended point' },
      { lon: -13.0617, lat: 8.3967, label: 'VES B', kind: 'VES point' },
      { lon: -13.11, lat: 8.35, kind: 'water point' }] }), true);
    await look('study area of a district', charts.studyAreaMap({ width, points: [], site: null,
      window: C.areaWindow({ district: 'Bonthe' }, null, 40) }), true);
    for (const [border, lon, lat] of [['eastern', -10.37, 8.45], ['north western', -13.25, 9.2],
      ['northern', -11.6, 9.9], ['southern', -11.3, 7.1]]) {
      await look(`study area on the ${border} border`, charts.studyAreaMap({ width, points: [], site: null,
        window: { lon, lat, radiusKm: 40, label: 'Border', exact: false } }), true);
    }
    for (const kind of ['geology', 'aquifer']) {
      await look(kind + ' map', charts.thematicMap({ kind, width, window: local, site: rokel,
        district: 'Western Area Rural' }), true);
      await look(kind + ' map of the country', charts.thematicMap({ kind, width, window: null, site: null,
        district: '' }), true);
    }
    await look('coverage by chiefdom', coverage((f) => shade[f.properties.name], ['chiefdom', 'district']), true);
    await look('coverage by district', coverage((f) => 150 + 37 * districtOf[f.properties.name].length, ['district']), true);
    await look('portfolio', charts.siteMap({ title: 'Boreholes of the programme', width, named: true,
      points: [['Kandeh Town', -13.05, 8.36, '#2E7D5B'], ['Tawopaneh', -12.4, 9.0, '#B23A2E'],
        ['Komende', -11.3, 8.0, '#2E7D5B']]
        .map(([label, lon, lat, colour]) => ({ label, lon, lat, colour, shape: 'o', size: 7.5 })),
      key: [{ label: 'Successful', kind: 'point', size: 7, colour: '#2E7D5B' },
        { label: 'Dry', kind: 'point', size: 7, colour: '#B23A2E' }] }), true);
    await look('water points', charts.siteMap({ title: 'Water points', width, fit: 'points',
      site: { lon: -11.74, lat: 7.96, label: 'Bo' }, points: Array.from({ length: 30 }, (_, i) => ({
        lon: -11.74 + 0.02 * Math.sin(i * 12.9), lat: 7.96 + 0.02 * Math.cos(i * 7.7), shape: 'o', size: 6,
        colour: '#2E7D5B' })), key: [{ label: 'Functional', kind: 'point', colour: '#2E7D5B' }] }), true);
    /* the survey's own maps: two villages 20 km apart, and a grid of a
     * hundred metres between pegs */
    await look('survey of two villages', charts.subsurfaceMap(Object.assign({ title: 'Aquifer protective capacity' },
      C.protectiveCapacityMapData([peg('A (1)', 708958, 926355, 0.05), peg('B (2)', 727012, 916125, 0.32)], {})),
    { zone: 28, width }), false);
    await look('survey of one field', charts.subsurfaceMap(surface(Array.from({ length: 9 }, (_, k) =>
      peg('VES ' + (k + 1), 710000 + 110 * (k % 3), 926000 + 90 * Math.floor(k / 3), 12 + 3 * (k % 4)))),
    { zone: 28, width }), false);
    const line = Array.from({ length: 12 }, (_, k) => peg('VES ' + (k + 1), 710000 + 98.5 * k, 926000 + 17.4 * k,
      90 - 5 * k));
    await look('survey along a line', charts.subsurfaceMap(surface(line), { zone: 28, width }), false);
    await look('drill targets 100 m apart', target([peg('VES 3', 710195, 925994, 67), peg('VES 2', 710105, 925999, 51),
      peg('VES 1', 710000, 926006, 36)]), false);
    await look('drill targets along a line', target(line), false);
    /* soundings 100 m apart stand two points apart on a map 20 km across */
    const close = [peg('A (1)', 708958, 926355), peg('B (2)', 709052, 926389), peg('C (3)', 709146, 926423)];
    await look('study area of three close soundings', survey(close), true);
    await look('study area of twelve close soundings', survey(line), true);
    /* the inset would cover one of these wherever it stood */
    const bo = { lon: -11.7383, lat: 7.9647, label: 'Bo' }, north = 3.2 / 111.32;
    const east = north / Math.cos(bo.lat * Math.PI / 180);
    await look('study area with points in every corner', charts.studyAreaMap({ width, site: bo,
      window: Object.assign({ radiusKm: 5, exact: true }, bo), points: [[1, 1], [1, -1], [-1, 1], [-1, -1]]
        .map(([x, y]) => ({ lon: bo.lon + x * east, lat: bo.lat + y * north, kind: 'water point' })) }), true);
    /* and the scale bar and the arrow would each cover one of these in any corner */
    await look('study area with points right in the corners', charts.studyAreaMap({ width, site: bo,
      window: Object.assign({ radiusKm: 5, exact: true }, bo), points: [[1, 1], [1, -1], [-1, 1], [-1, -1]]
        .map(([x, y]) => ({ lon: bo.lon + x * 0.042, lat: bo.lat + y * 0.042, kind: 'water point' })) }), true);
    await look('study area a sounding is outside of', charts.studyAreaMap({ width, site: rokel,
      window: Object.assign({}, local, { radiusKm: 5 }), points: soundings([peg('B (2)', 727012, 916125)]) }), true);
    /* the last longitude of this one stands close to the right edge */
    await look('study area with a longitude at its edge', charts.studyAreaMap({ width, points: [],
      window: { lon: -11.04, lat: 8.165, radiusKm: 40, label: 'Edge', exact: true },
      site: { lon: -11.04, lat: 8.165, label: 'Edge' } }), true);
    const long = { lon: -12.03, lat: 8.9, label: 'Saint Augustine Agricultural Secondary School and ' +
      'Community Health Post, Upper Makonkonde Section' };
    await look('study area with a long name', charts.studyAreaMap({ width, points: [], site: long,
      window: Object.assign({ radiusKm: 40, exact: true }, long) }), true);
    await look('location map with a long name', charts.siteMap({ title: 'Location map - ' + long.label, width,
      site: long, home: { name: 'Bombali', districts: ['bombali'] } }), true);
    await look('location map of a site in Kono', charts.siteMap({ title: 'Location map - Yengema, Kono District',
      width, site: { lon: -11.04, lat: 8.61, label: 'Yengema' }, home: { name: 'Kono', districts: ['kono'] } }), true);
  } finally {
    if (print) charts.usePrintPalette(false);
    host.remove();
  }
  return out;
}

/* Runs in the page. Rokel written with zone 29 stands in Ivory Coast, where
 * nothing is bundled: what is drawn and said of it, and of a borehole there
 * among the programme's. */
async function wrongZone() {
  const { charts, core: C, app } = window.GWT;
  const said = 'Coordinates convert to 8.3754 N, 7.1020 W which is outside Sierra Leone; ' +
    'check easting/northing and the UTM zone.';
  const spot = { lon: -7.10199, lat: 8.37537, label: 'Rokel' };
  const off = Object.assign({ radiusKm: 40, exact: true }, spot);
  const words = (svg) => Array.from(svg.querySelectorAll('text')).map((t) => t.textContent).join(' ');
  const keyed = (svg) => Array.from(svg.querySelectorAll('[data-key]')).map((g) => g.getAttribute('data-key'));
  const local = [charts.studyAreaMap({ window: off, points: [], site: spot }),
    charts.thematicMap({ kind: 'geology', window: off, site: spot }),
    charts.thematicMap({ kind: 'aquifer', window: off, site: spot }),
    charts.siteMap({ title: 'Water points', fit: 'points', site: spot, points: [] })];
  const where = charts.siteMap({ title: 'Location map', site: spot, home: { name: '', districts: [] } });
  const status = [['Successful', '#2E7D5B'], ['Dry', '#B23A2E']]
    .map(([label, colour]) => ({ label, colour, kind: 'point', size: 7 }));
  const programme = charts.siteMap({ title: 'Programme', key: status, points: [
    { lon: -11.74, lat: 7.96, label: 'Bo', colour: '#2E7D5B' }, Object.assign({ colour: '#B23A2E' }, spot)] });
  const out = {
    local: local.filter(Boolean).length,
    where: words(where).includes(said) && !keyed(where).includes('site') && !where.querySelector('[data-marker="site"]'),
    programme: keyed(programme).includes('Successful') && !keyed(programme).includes('Dry') &&
      words(programme).includes('Not on this map, because the coordinates are outside Sierra Leone: Rokel.'),
  };

  /* the page and the report of a project with that position */
  const S = window.GWT.support, real = S.download, held = app.store.get('site');
  app.store.set('site', Object.assign({}, held, { easting: 709000, northing: 926300, utm_zone: 29 }));
  let file = null;
  S.download = (name, data) => { if (/docx$/.test(name)) file = data; };
  try {
    await app.goto('site');
    await new Promise((resolve) => setTimeout(resolve, 400));
    out.page = [document.querySelectorAll('#page-host svg.sheet-paper').length,
      document.querySelector('#page-host').textContent.split(said).length - 1];
    await app.buildReport('supervision');
  } finally { S.download = real; app.store.set('site', held); }
  const parts = await S.unzip(new Uint8Array(await new Response(file).arrayBuffer()));
  const text = new TextDecoder().decode(parts['word/document.xml']).replace(/<[^>]+>/g, '');
  out.report = [text.includes(said), text.includes('Location of Rokel'), text.includes('Study area at Rokel'),
    text.includes('Geological setting around'), text.includes('Aquifer type and productivity around')];
  return out;
}

/* Runs in the page. What the keys and the sources under the maps say, at places
 * where they said too much or too little: tests/test_cartography.py has the same
 * places. */
async function keysAndSources() {
  const { charts, core: C, app } = window.GWT;
  const keyed = (svg) => Array.from(svg.querySelectorAll('[data-key]')).map((g) => g.getAttribute('data-key'));
  const flat = (text) => text.replace(/\s+/g, ' ').trim();
  const words = (svg) => flat(Array.from(svg.querySelectorAll('text')).map((t) => t.textContent).join(' '));
  const source = (name) => C.phrase('maps.credit_' + name);
  const has = (svg, there, absent) => there.every((name) => words(svg).includes(source(name))) &&
    absent.every((name) => !words(svg).includes(source(name)));
  const lines = (list, there, absent) => there.every((name) => list.includes(name)) &&
    absent.every((name) => !list.includes(name));
  const at = (label, lat, lon, radiusKm) => ({ label, lat, lon, radiusKm, exact: false });
  const study = (area) => charts.studyAreaMap({ window: area, points: [], site: null });
  const unit = (kind, area, district) => charts.thematicMap({ kind, window: area, site: null, district });
  const out = {}, near = study(at('Mendetown', 8.0509, -12.8034, 5)), wide = study(at('Tombay', 7.6047, -12.9065, 40));
  out.streams = lines(keyed(near), ['River', 'Chiefdom border'], ['District border', 'Trunk road']) &&
    lines(keyed(wide), ['Secondary road'], ['River']);
  const aquifers = keyed(unit('aquifer', at('Balie', 8.857, -13.0922, 40), 'Port Loko'));
  out.ground = lines(aquifers, ['Trunk road', 'Primary road', 'Secondary road', 'River', 'National border',
    'District border', 'Unconsolidated intergranular aquifer - moderate to high productivity'], []) &&
    !aquifers.some((name) => name.startsWith('Igneous intrusive aquifer'));
  /* the areas: a wide river and a stream; the wide Sewa alone, which hides its
   * own line; neither; and the sea, both, and the ground across the border */
  const [abroad, sea, wideRiver] = ['abroad', 'sea', 'water'].map((name) => C.phrase('maps.key_' + name));
  const balie = at('Balie', 8.857, -13.0922, 40);
  out.areas = lines(keyed(near), [wideRiver, 'River'], [sea, abroad]) &&
    lines(keyed(study(at('Benduma', 8.0007, -12.1413, 5))), [wideRiver], ['River', sea]) &&
    lines(keyed(study(at('Falaba', 9.8528, -11.3203, 10))), ['Primary road'], [abroad, sea, wideRiver, 'River']) &&
    lines(keyed(study(balie)), [sea, wideRiver], [abroad]) && lines(aquifers, [abroad, sea, wideRiver], []);
  /* the boundaries, where neither a border nor a chiefdom's name nor the
   * thumbnail is on the map; no thumbnail on a map of most of the country; and
   * no key for a district there is not */
  const bumpe = { label: 'Bumpe', lat: 7.8914, lon: -11.9045, radiusKm: 5, exact: true };
  const filled = Array.from({ length: 289 }, (_, i) => ({ kind: 'water point',
    lat: bumpe.lat + (Math.floor(i / 17) - 8) * 0.6 / 111.32,
    lon: bumpe.lon + (i % 17 - 8) * 0.6 / 111.32 / Math.cos(bumpe.lat * Math.PI / 180) }));
  const [full, open] = [filled, []].map((points) => charts.studyAreaMap({ window: bumpe, points, site: null }));
  const inset = (svg) => !!svg.querySelector('[data-furniture="inset"]');
  out.boundaries = !inset(full) && inset(open) && has(full, ['basemap', 'relief'], ['boundaries']) &&
    has(open, ['boundaries', 'basemap', 'relief'], []) &&
    [full, open].every((svg) => !keyed(svg).some((name) => /border/.test(name)));
  const around = (km) => inset(charts.thematicMap({ kind: 'geology', window: at('Middle', 8.45, -11.8, km), site: null }));
  out.thumbnail = [40, 150, 400].map(around).join() === 'true,false,false';
  const lit = (name) => {
    const svg = charts.siteMap({ title: 'Location map', site: null, home: C.homeDistrict({ district: name }, null) });
    return svg.querySelectorAll('[data-home]').length + ':' + keyed(svg).filter((label) => label.startsWith(name)).join();
  };
  out.district = [lit('Kono'), lit('Narnia')].join(' ') === '1:Kono District 0:';

  out.valley = ['geology', 'aquifer'].every((kind) => {
    const names = keyed(unit(kind, at('Mattru Jong', 7.6071, -12.18, 20), 'Bonthe'));
    return lines(names, [C.phrase('maps.key_not_mapped'), 'River'], ['Surface water']) &&
      !names.some((name) => /water \(/i.test(name));
  });
  /* a rock that no more than the line of the frame would cover, the strips up to
   * half a kilometre wide that the layer leaves between two rocks, and ground
   * without a gap */
  const rocks = (name, lat, lon, district) => keyed(unit('geology', at(name, lat, lon, 40), district));
  const edge = rocks('Bake - Laimbray', 8.8517, -13.073, 'Port Loko'), gap = C.phrase('maps.key_not_mapped');
  out.slivers = lines(edge, ['Bullom Group (Q, Tb; USGS Qe)'], []) &&
    !edge.some((name) => name.startsWith('Freetown Layered Complex')) &&
    lines(rocks('Kathantineh', 9.2735, -12.5882, 'Karene'), [gap], []) &&
    lines(rocks('Falaba', 9.8528, -11.3203, 'Falaba'), [], [gap]);

  const survey = (spots) => charts.subsurfaceMap(Object.assign({ title: 'Aquifer protective capacity' },
    C.protectiveCapacityMapData(spots.map(([lat, lon], i) => {
      const peg = C.geographicToUtm(lat, lon);
      return { label: 'VES ' + (i + 1), easting: peg.easting, northing: peg.northing, value: 0.3, kind: 'VES point' };
    }), {})), { zone: 28 });
  const border = survey([[9.0662, -13.2464], [9.0755, -13.2380], [9.0602, -13.2325]]);
  const inland = survey([[8.0509, -12.8134], [8.0600, -12.8034], [8.0420, -12.7934]]);
  out.survey = keyed(border).includes('National border') && has(border, ['boundaries', 'basemap', 'relief'], []) &&
    !keyed(inland).includes('National border') && has(inland, ['basemap', 'relief'], ['boundaries']);

  /* a made-up surface on real ground: the border of two districts, a road and
   * a village */
  const n = 120, step = 1 / 3600, z = new Float64Array(n * n);
  const lons = Float64Array.from({ length: n }, (_, k) => -11.95 + k * step);
  const lats = Float64Array.from({ length: n }, (_, k) => 8.735 + k * step);
  z.forEach((_, k) => { z[k] = 100 + 0.05 * (k % n) + 6 * Math.sin(Math.floor(k / n) / 19) * Math.cos((k % n) / 23); });
  const grid = { lons, lats, z, rows: n, cols: n, shown: [2, 118, 2, 118], assumedSea: null,
    sourceId: 'copernicus_glo30', seaClean: true, label: 'a generated window' };
  const analysis = C.analyseTerrain(grid, null, null, 'float64', grid.shown);
  const relief = charts.terrainRelief(C.terrainDisplayLayers(analysis, grid, 1024), { summary: analysis.summary,
    parts: analysis.parts, captions: C.terrainCaptions(analysis, null, 'Testville'), figureCredit: 'Elevation: a test.' });
  out.terrain = lines(keyed(relief), [C.phrase('maps.key_contour', { interval: analysis.summary.contour_interval }),
    'Drainage line', 'Road', 'District border'], ['River']) &&
    has(relief, ['boundaries', 'roads'], ['basemap', 'relief']);

  /* the same ground with a sea along its west edge, a tile of it missing, and
   * a gap inland: what is painted over it, and the looks its lines have */
  const figures = (ground, missing) => {
    const held = Object.assign({}, grid, { z: ground, assumedSea: missing });
    const worked = C.analyseTerrain(held, null, null, 'float64', held.shown);
    const display = C.terrainDisplayLayers(worked, held, 1024), looks = new Set();
    worked.parts.forEach((part) => part.stretch_flat.forEach((flat) => {
      if (flat) looks.add('drainage_flat');
      if (part.edge_contaminated) looks.add('drainage_uncertain'); else if (!flat) looks.add('drainage');
    }));
    if (display.raised.some((v) => v)) looks.add('filled');
    const draw = (name) => keyed(charts[name](display, { summary: worked.summary, parts: worked.parts,
      captions: C.terrainCaptions(worked, null, 'Testville'), figureCredit: 'Elevation: a test.' }));
    return { relief: draw('terrainRelief'), wetness: draw('wetnessMap'), looks };
  };
  const coast = z.slice(), missing = new Uint8Array(n * n);
  coast.forEach((_, k) => {
    const row = Math.floor(k / n), column = k % n;
    if (column < 30) coast[k] = column - 30;
    if (column < 20 && row > 90) { coast[k] = NaN; missing[k] = 1; }
    if (row > 40 && row < 50 && column > 70 && column < 80) coast[k] = NaN;
  });
  const entries = (names) => names.map((name) => C.phrase('maps.key_' + name));
  const every = ['drainage', 'drainage_flat', 'drainage_uncertain', 'filled'];
  const says = (one, over, not) => lines(one.relief, entries(every.filter((name) => one.looks.has(name)).concat(over)),
    entries(every.filter((name) => !one.looks.has(name)).concat(not))) &&
    lines(one.wetness, entries(['lightened'].concat(over)), entries(every.concat(not)));
  const hills = figures(z, null), shore = figures(coast, missing), painted = ['taken_as_sea_hatched', 'no_height'];
  out.tints = ['drainage', 'drainage_flat', 'filled'].every((name) => hills.looks.has(name)) &&
    says(hills, [], painted.concat('taken_as_sea')) && says(shore, painted, ['taken_as_sea']);

  const drawn = {}, here = app.siteLatLon();
  const rows = Array.from({ length: 60 }, (_, i) => ({ status_clean: 'Functional',
    lat_deg: here.lat + 0.004 * Math.sin(i), lon_deg: here.lon + 0.004 * Math.cos(i) }));
  app.derived.waterPoints = C.parseWpdxRecords(rows, []);
  for (const name of ['site', 'waterpoints', 'coverage']) {
    await app.goto(name);
    for (let i = 0; i < 100 && !document.querySelector('#page-host svg.sheet-paper'); i++) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    drawn[name] = Array.from(document.querySelectorAll('#page-host svg.sheet-paper'));
  }
  app.derived.waterPoints = null;
  const marked = drawn.site.filter((svg) => svg.querySelector('[data-marker="water point"]'));
  const without = drawn.site.filter((svg) => !marked.includes(svg));
  out.water = marked.length === 1 && has(marked[0], ['water_points'], ['population']) && without.length > 0 &&
    without.every((svg) => has(svg, [], ['water_points'])) &&
    drawn.waterpoints.length === 1 && has(drawn.waterpoints[0], ['water_points'], ['population']) &&
    drawn.coverage.length === 1 && has(drawn.coverage[0], ['water_points', 'population', 'boundaries'], ['relief']) &&
    lines(keyed(drawn.coverage[0]), ['National border', 'District border'], ['Trunk road', 'River']);
  return out;
}

/* Runs in the page. The colours at places the old maps had wrong, as they come
 * out of the PNG a report prints. */
async function places() {
  const { charts, core: C } = window.GWT;
  const at = async (svg, spots) => {
    const png = await charts.toPng(svg, { scale: 2 }), image = new Image();
    image.src = png.dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const pen = canvas.getContext('2d');
    pen.drawImage(image, 0, 0);
    document.body.appendChild(svg);
    const map = svg.querySelector('[data-frame]'), page = svg.getBoundingClientRect(), m = map.getScreenCTM();
    const [wide, high] = map.getAttribute('data-frame').split(' ').map(Number);
    const box = map.getAttribute('data-box').split(' ').map(Number), k = image.width / page.width;
    const seen = spots.map(([lon, lat]) => {
      const x = (m.e + (lon - box[0]) / (box[2] - box[0]) * wide * m.a - page.left) * k;
      const y = (m.f + (box[3] - lat) / (box[3] - box[1]) * high * m.d - page.top) * k;
      const [r, , b] = pen.getImageData(Math.round(x), Math.round(y), 1, 1).data;
      return lon < box[0] || lon > box[2] || lat < box[1] || lat > box[3] ? 'off the map' : b > r + 12 ? 'sea' : 'land';
    });
    svg.remove();
    return seen.join();
  };
  const window_ = (lon, lat) => ({ lon, lat, radiusKm: 40, label: 'Border', exact: false });
  return {
    east: await at(charts.studyAreaMap({ window: window_(-10.37, 8.45), points: [], site: null }),
      [[-10.03, 8.35], [-10.02, 8.6], [-10.5, 8.4]]),
    west: await at(charts.studyAreaMap({ window: window_(-13.25, 9.2), points: [], site: null }),
      [[-13.375, 9.4], [-13.2, 9.12], [-13.5, 9.25]]),
    country: await at(charts.siteMap({ title: 'Location map', site: null, home: { name: '', districts: [] } }),
      [[-11.8, 8.6], [-13.0, 7.3], [-10.3, 9.6]]),
    /* the paper of a map in the theme the page has now */
    paper: charts.siteMap({ title: 'Location map' }).querySelector('rect').getAttribute('fill').toLowerCase(),
    distances: (() => {
      const points = [['A (1)', 708958, 926355, 48, true], ['B (2)', 727012, 916125, 29, false]]
        .map(([label, easting, northing, value, recommended]) => (
          { label, easting, northing, value, recommended, text: label, compact_text: label }));
      const svg = charts.suitabilityMap({ title: 'Drill-target suitability', cmap: 'RdYlGn', grid: null, tie_note: '',
        note: '', levels: C.linspace(0, 100, 11), cbar_label: 'Drilling suitability', legend: [], points,
        extent: C.mapExtent(points) }, { zone: 28 });
      document.body.appendChild(svg);
      const spots = Array.from(svg.querySelectorAll('[data-peg]')).map((t) => t.getBoundingClientRect());
      const map = svg.querySelector('[data-frame]'), wide = Number(map.getAttribute('data-frame').split(' ')[0]);
      const apart = spots.length < 2 ? 0 : Math.abs(spots[0].x - spots[spots.length - 1].x) / (wide * map.getScreenCTM().a);
      svg.remove();
      return apart;
    })(),
  };
}

/* Runs in the page. The names of the profiling lines of a survey plan on a phone
 * that stand on the frame: one did, on a line that starts by the edge. The ground
 * is made up, with a valley and a ridge for the plan to cross. */
function linesOnTheFrame() {
  const { charts, core: C } = window.GWT, n = 300, step = 1 / 3600, z = new Float64Array(n * n);
  const axis = (from) => Float64Array.from({ length: n }, (_, k) => from + (k - n / 2) * step);
  z.forEach((_, i) => {
    const r = Math.floor(i / n), c = i % n, along = (r + c) / Math.SQRT2, across = (r - c) / Math.SQRT2;
    z[i] = 100 + 0.05 * c + 6 * Math.sin(r / 19) * Math.cos(c / 23) -
      (r > 60 && r < 240 ? 10 * Math.exp(-(((c - 130) / 3) ** 2)) : 0) +
      (along > 100 && along < 320 ? 10 * Math.exp(-(((across - 40) / 3) ** 2)) : 0);
  });
  const grid = { lons: axis(-11.95), lats: axis(8.78), z, rows: n, cols: n, shown: [10, n - 10, 10, n - 10],
    assumedSea: null, sourceId: 'copernicus_glo30', seaClean: true, label: 'a generated window' };
  const analysis = C.analyseTerrain(grid, null, null, 'float64', grid.shown);
  const lineaments = C.lineamentCandidates(analysis, null, null), at = [grid.lons[145], grid.lats[150]];
  const plan = C.surveyPlan(lineaments, analysis.core || grid, analysis.parts, at, []);
  const svg = charts.surveyPlanMap(C.terrainDisplayLayers(analysis, grid, 1024), { width: 316, plan, lineaments,
    captions: Object.assign({}, C.terrainCaptions(analysis, null, 'Testville'), C.surveyPlanCaptions(plan, 'Testville')),
    axes: { lons: grid.lons, lats: grid.lats }, summary: analysis.summary, parts: analysis.parts,
    figureCredit: 'Elevation: a test.', site: { lon: at[0], lat: at[1], label: 'Testville' } });
  document.body.appendChild(svg);
  const map = svg.querySelector('[data-frame]'), m = map.getScreenCTM();
  const wide = Number(map.getAttribute('data-frame').split(' ')[0]) * m.a;
  const names = Array.from(svg.querySelectorAll('[data-line-name]')).map((t) => [t.textContent, t.getBoundingClientRect()]);
  svg.remove();
  return { names: names.length, cut: names.filter(([, box]) => box.left < m.e + 3 || box.right > m.e + wide - 3)
    .map(([name]) => name) };
}

/* Runs in the page. The two tints of one map that are the nearest to each other,
 * by how light they are, which is what a photocopy keeps. The ground abroad was
 * hardly told from ground that is not mapped, or that has no figure. */
function nearestTints() {
  const { charts, core: C } = window.GWT, { sea, land, foreignLand, notMapped } = charts.mapTones;
  const rocks = { sea, land, foreignLand, notMapped, ...charts.geologyColours };
  const classes = Object.fromEntries(C.loadServiceClasses().map((band) => [band.label, band.colour]));
  const least = (pairs) => pairs.map(([a, b, one, two]) =>
    [Math.abs(charts.relativeLuminance(one) - charts.relativeLuminance(two)), a, b]).sort((a, b) => a[0] - b[0])[0];
  const every = Object.entries(rocks);
  return [least(every.flatMap(([a, one], i) => every.slice(i + 1).map(([b, two]) => [a, b, one, two]))),
    least(Object.entries(classes).map(([a, one]) => [a, 'foreignLand', one, foreignLand]))];
}

/* Runs in the page. How far the names of the two small districts of the
 * peninsula stand from them, as shares of the width of a location map. */
function leaders({ width, print, site }) {
  const { charts, core: C } = window.GWT;
  if (print) charts.usePrintPalette(true);
  const svg = charts.siteMap({ title: 'Location map', site, home: C.homeDistrict({ district: '' }, site), width });
  if (print) charts.usePrintPalette(false);
  const across = Number(svg.querySelector('[data-frame]').getAttribute('data-frame').split(' ')[0]);
  return ['Rural', 'Urban'].map((name) => {
    const line = svg.querySelector(`[data-leader="Western Area ${name}"] line`);
    if (!line) return null;
    const [x1, y1, x2, y2] = ['x1', 'y1', 'x2', 'y2'].map((k) => Number(line.getAttribute(k)));
    return Math.hypot(x2 - x1, y2 - y1) / across;
  });
}

await withPage(async (page, base, consoleErrors) => {
  await page.goto(base + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.GWT && window.GWT.app);
  await page.evaluate(async () => {
    await window.GWT.app.loadSample('rokel');
    await window.GWT.load('charts');
    await window.GWT.load('geo');
    await document.fonts.ready;
  });
  const country = ['location map', 'location map without a position', 'geology map of the country',
    'aquifer map of the country', 'coverage by chiefdom', 'coverage by district', 'portfolio',
    'location map of a site in Kono'];
  /* on a phone 390 px wide a card leaves its map 316 px */
  for (const [where, width, print] of [['on the page', 900, false], ['on a phone', 316, false],
    ['in a report', 640, true]]) {
    /* a phone is known by its window, and its maps are laid out for it */
    await page.setViewportSize({ width: width < 500 ? 390 : 1360, height: 900 });
    const { names, found, districts, texts } = await page.evaluate(faults, { width, print });
    check(`${where}: every map was drawn (${names.length})`, names.length === 30, names.join(', '));
    names.concat(Object.keys(found).filter((n) => !names.includes(n))).forEach((name) => {
      check(`${where}: ${name}`, !found[name], (found[name] || []).slice(0, 6).join('\n     '));
    });
    country.slice(0, 1).concat(country.slice(4)).forEach((name) => {
      const missing = ['Bo', 'Bombali', 'Bonthe', 'Falaba', 'Kailahun', 'Kambia', 'Karene', 'Kenema', 'Koinadugu',
        'Kono', 'Moyamba', 'Port Loko', 'Pujehun', 'Tonkolili', 'Western Area Rural', 'Western Area Urban']
        .filter((n) => !(districts[name] || []).includes(n));
      check(`${where}: ${name} names the districts`, missing.length === 0, 'missing: ' + missing.join(', '));
    });
    const site = width < 500 ? { label: 'Bambara Town', lat: 8.4866, lon: -13.2282 } :
      { label: 'Ricketts', lat: 8.1009, lon: -13.2362 };
    const far = await page.evaluate(leaders, { width, print, site });
    check(`${where}: the names of the districts of the peninsula stand near it`,
      far.every((share) => share !== null && share < (width < 500 ? 0.22 : 0.16)), JSON.stringify(far));
    /* a reader finds a place by the main towns, which stood under the names.
     * The star of a site at Rokel stands on Waterloo, and on a phone that of
     * Yengema on Koidu */
    ['location map', 'location map of a site in Kono', 'coverage by district'].forEach((name, k) => {
      const missing = ['Freetown', 'Kabala', 'Bo'].concat(k ? 'Waterloo' : [], k === 1 && width < 500 ? [] : 'Koidu')
        .filter((town) => !texts[name].split(' | ').includes(town));
      check(`${where}: ${name} names the main towns`, missing.length === 0, 'missing: ' + missing.join(', '));
    });
    check(`${where}: the recommended sounding is always named, and a borehole of the portfolio`,
      texts['study area of three close soundings'].includes('A (1)') &&
      texts['study area of twelve close soundings'].includes('VES 1') &&
      ['Kandeh Town', 'Tawopaneh', 'Komende'].every((n) => texts.portfolio.includes(n)), '');
    check(`${where}: the key names no sounding that is off the map`,
      !/recommended point/i.test(texts['study area a sounding is outside of']) &&
      /recommended point/i.test(texts['study area of three close soundings']), texts['study area a sounding is outside of']);
    const credit = await page.evaluate(() => window.GWT.core.phrase('maps.credit_basemap').split(',')[0]);
    const flat = (name) => (texts[name] || '').replace(/ \| /g, ' ');
    const small = ['survey of one field', 'drill targets 100 m apart'];
    check(`${where}: the sources stand on every map, and roads only on a survey wide enough for them`,
      names.filter((n) => !small.includes(n)).every((n) => flat(n).includes(credit)) &&
        small.every((n) => !flat(n).includes('OpenStreetMap')),
      names.filter((n) => !flat(n).includes(credit)).join(', '));
  }

  await page.setViewportSize({ width: 390, height: 900 });
  const plan = await page.evaluate(linesOnTheFrame);
  await page.setViewportSize({ width: 1360, height: 900 });
  check('on a phone: the survey plan names its lines inside the frame', plan.names > 0 && !plan.cut.length,
    JSON.stringify(plan));
  const near = await page.evaluate(nearestTints);
  check('the tints of a geology map, and the ground abroad on the coverage map, are told apart in grey',
    near.every(([apart]) => apart >= 0.05), JSON.stringify(near));
  const light = await page.evaluate(places);
  check('the land goes on past the eastern border', light.east === 'land,land,land', light.east);
  check('Guinea has its own shore in the north west', light.west === 'land,land,sea', light.west);
  check('the country, the ocean and the neighbour are told apart', light.country === 'land,sea,land', light.country);
  check('two villages 20 km apart fill their map', light.distances > 0.4, String(light.distances));
  await page.emulateMedia({ colorScheme: 'dark' });
  await page.evaluate(() => { document.documentElement.setAttribute('data-theme', 'dark'); });
  const dark = await page.evaluate(places);
  check('a map is the same sheet of paper in the dark theme', JSON.stringify(dark) === JSON.stringify(light),
    JSON.stringify([light, dark]));

  const away = await page.evaluate(wrongZone);
  check('a position off the bundled ground has no local map', away.local === 0, String(away.local));
  check('the location map says that the position is outside the country, and keys no star', away.where);
  check('the programme map keys what is on it and names the borehole that is not', away.programme);
  check('the site page draws its location map alone and says why, by the position, on the map and by the geology',
    String(away.page) === '1,3', String(away.page));
  check('the report has the location map and the sentence, and no map of the ground round the site',
    String(away.report) === 'true,true,false,false,false', String(away.report));

  const said = await page.evaluate(keysAndSources);
  check('a stream without a name is keyed where one is drawn, and no river where none is', said.streams);
  check('the maps of the ground key their roads, rivers and borders, and no aquifer that is off the shore', said.ground);
  check('the sea, the wide rivers and the ground across the border are keyed where they are drawn', said.areas);
  check('the boundaries are credited only where a border, a name of theirs or the inset is on the map', said.boundaries);
  check('a map of most of the country has no thumbnail of it', said.thumbnail);
  check('a district that is not one lights no ground and is not keyed', said.district);
  check('a valley the source layers call water is land they do not map, with its river', said.valley);
  check('a rock or a strip that is not mapped is keyed where it can be seen, and not where the frame covers it',
    said.slivers);
  check('a survey map names the source of a border on it, and of the relief', said.survey);
  check('a terrain figure keys its contours, streams, roads and borders, and names their sources', said.terrain);
  check('and the hollows, the paler lines, the sea and the gaps it paints, where it has them', said.tints);
  check('the maps of water points and of coverage name the sources of their figures', said.water, JSON.stringify(said));

  /* the page itself: the first map a visitor sees carries the relief */
  await page.evaluate(() => { window.GWT.app.goto('site'); });
  const seen = await page.waitForFunction(() =>
    document.querySelectorAll('svg.sheet-paper image[data-relief]').length, null, { timeout: 60000 })
    .then((handle) => handle.jsonValue(), () => 0);
  check('the maps of the site page carry the relief', seen > 0, String(seen));

  /* a map is saved on a palette, where a red star is still that red */
  const saved = await page.evaluate(async () => {
    const { charts, support: S } = window.GWT;
    const svg = charts.siteMap({ title: 'Location map', site: { lon: -13.0917, lat: 8.3667, label: 'Rokel' },
      home: { name: 'Western Area Rural', districts: ['western area rural'] } });
    const png = await charts.toPng(svg), bytes = S.base64ToBytes(png.dataUrl), image = new Image();
    image.src = png.dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas');
    canvas.width = image.width; canvas.height = image.height;
    const pen = canvas.getContext('2d');
    pen.drawImage(image, 0, 0);
    document.body.appendChild(svg);
    const page_ = svg.getBoundingClientRect(), k = image.width / page_.width;
    const star = svg.querySelector('[data-marker="site"]'), at = star.getBoundingClientRect();
    const dot = pen.getImageData(Math.round((at.x + at.width / 2 - page_.left) * k),
      Math.round((at.y + at.height / 2 - page_.top) * k), 1, 1).data;
    svg.remove();
    const plain = await charts.toPng(charts.siteMap({ title: 'x' }), { scale: 1 });
    return { palette: bytes[25] === 3, megabytes: bytes.length / 1e6, size: [image.width, image.height, png.width, png.height],
      star: '#' + Array.from(dot).slice(0, 3).map((v) => v.toString(16).padStart(2, '0')).join(''),
      drawn: (star.matches('[fill]') ? star : star.querySelector('[fill]')).getAttribute('fill').toLowerCase(),
      other: S.base64ToBytes(plain.dataUrl)[25] };
  });
  check('a map is saved on a palette, a third of the size, and its star keeps its red',
    saved.palette && saved.megabytes > 0.2 && saved.megabytes < 1 && saved.star === saved.drawn &&
    saved.size[0] === saved.size[2] && saved.size[1] === saved.size[3], JSON.stringify(saved));

  /* an inventory of the whole country, its rows in no order: the map marks the
   * points around the site, and the star stands over them */
  const marked = await page.evaluate(async () => {
    const app = window.GWT.app, C = window.GWT.core, at = app.siteLatLon(), rows = [];
    let seed = 7;
    const chance = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    for (let i = 0; i < 3000; i++) {
      rows.push({ lat_deg: 6.95 + 3 * chance(), lon_deg: -13.28 + 3 * chance(), status_clean: 'Functional' });
    }
    app.derived.waterPoints = C.parseWpdxRecords(rows, []);
    await app.goto('site');
    await new Promise((resolve) => setTimeout(resolve, 600));
    const near = C.pointsWithin(app.derived.waterPoints, at.lat, at.lon, Infinity);
    const map = Array.from(document.querySelectorAll('#page-host svg.sheet-paper'))
      .find((svg) => svg.querySelector('[data-marker="water point"]'));
    /* where each marker stands on the map, in degrees */
    const frame = map.querySelector('[data-frame]'), m = frame.getScreenCTM();
    const [wide, high] = frame.getAttribute('data-frame').split(' ').map(Number);
    const box = frame.getAttribute('data-box').split(' ').map(Number);
    const stand = Array.from(map.querySelectorAll('[data-marker="water point"]')).map((mark) => {
      const seen = mark.getBoundingClientRect();
      return [box[0] + (seen.x + seen.width / 2 - m.e) / (wide * m.a) * (box[2] - box[0]),
        box[3] - (seen.y + seen.height / 2 - m.f) / (high * m.d) * (box[3] - box[1])];
    });
    const found = near.slice(0, 40).filter((p) =>
      stand.some(([lon, lat]) => Math.hypot(lon - p.lon, lat - p.lat) < 0.002)).length;
    const card = map.closest('.card').textContent;
    app.derived.waterPoints = null;
    const marks = Array.from({ length: 12 }, (_, i) => ({ kind: 'water point',
      lon: at.lon + 0.002 * Math.cos(i), lat: at.lat + 0.002 * Math.sin(i) }));
    const buried = window.GWT.charts.studyAreaMap({ points: marks, site: { lon: at.lon, lat: at.lat, label: 'Rokel' },
      window: { lon: at.lon, lat: at.lat, radiusKm: 40, exact: true, label: 'Rokel' } });
    const order = Array.from(buried.querySelectorAll('[data-frame] [data-marker]'))
      .map((mark) => mark.getAttribute('data-marker')).filter((kind) => kind === 'site' || kind === 'water point');
    return { shown: stand.length, nearest: found, said: /the 40 nearest of the 3,000 loaded/.test(card),
      last: order[order.length - 1], marks: order.length };
  });
  check('the study area map marks the water points nearest the site, and says how many',
    marked.shown === 40 && marked.nearest === 40 && marked.said, JSON.stringify(marked));
  check('the site\'s star stands over the water points beside it', marked.last === 'site' && marked.marks === 13,
    JSON.stringify(marked));

  /* the Site page says the reports open on the study area map */
  const opens = await page.evaluate(async () => {
    const S = window.GWT.support, app = window.GWT.app, real = S.download, got = {};
    for (const kind of ['supervision', 'geophysical']) {
      let file = null;
      S.download = (name, data) => { if (/docx$/.test(name)) file = data; };
      try { await app.buildReport(kind); } finally { S.download = real; }
      const parts = await S.unzip(new Uint8Array(await new Response(file).arrayBuffer()));
      const text = new TextDecoder().decode(parts['word/document.xml']).replace(/<[^>]+>/g, '');
      got[kind] = [text.split('Study area at Rokel').length - 1,
        text.indexOf('Study area at Rokel') < text.indexOf('Location of Rokel'), Math.round(new Blob([file]).size / 1e5) / 10];
    }
    return got;
  });
  check('a report opens on the study area map, once, before the location map',
    Object.values(opens).every((one) => one[0] === 1 && one[1]), JSON.stringify(opens));
  check('a report with the maps in it is under four megabytes',
    Object.values(opens).every((one) => one[2] < 4), JSON.stringify(opens));

  /* a sounding typed 100 km too far east has a position, and no star on the
   * map of 40 km: the caption said that the star was the recommended point */
  const astray = await page.evaluate(async () => {
    const { app, support: S } = window.GWT, d = app.derived, kept = d.interpretations;
    const real = S.download, first = kept.find((one) => one.rank === 1).sounding_id;
    let file = null;
    d.interpretations = kept.map((one) => (one.sounding_id === first ?
      Object.assign({}, one, { site_easting: one.site_easting + 100000 }) : one));
    S.download = (name, data) => { if (/docx$/.test(name)) file = data; };
    try { await app.buildReport('geophysical'); } finally { S.download = real; d.interpretations = kept; }
    const parts = await S.unzip(new Uint8Array(await new Response(file).arrayBuffer()));
    const text = new TextDecoder().decode(parts['word/document.xml']).replace(/<[^>]+>/g, '');
    const from = text.indexOf('Study area at Rokel');
    return [text.slice(from, from + 330), 'The recommended drilling point, ' + first + ', is beyond the edge of the map.'];
  });
  check('the caption in a report says that the recommended point is off the map, and not that it is starred',
    astray[0].includes(astray[1]) && !/The star is/.test(astray[0]), astray.join('\n     '));

  /* the soundings page draws the map the report prints. On ground five
   * kilometres wide, the least a map of points covers, the pegs of a survey
   * lay on one another and so did their names */
  await page.setViewportSize({ width: 1360, height: 900 });
  const settle = (route) => page.evaluate(async (name) => {
    await window.GWT.app.goto(name);
    await new Promise((resolve) => setTimeout(resolve, 600));
  }, route);
  await page.evaluate(() => {
    const d = window.GWT.app.derived, kept = d.interpretations;
    d.interpretations = [['A (1)', 708958, 926355], ['B (2)', 709052, 926389], ['C (3)', 709146, 926423]]
      .map(([name, easting, northing], k) => Object.assign({}, kept[k % kept.length],
        { sounding_id: name, site_easting: easting, site_northing: northing }));
  });
  await settle('ves');
  const drill = await page.evaluate(() => {
    const { app, core: C } = window.GWT, figure = Array.from(document.querySelectorAll('#page-host figure'))
      .find((one) => /Drill-target suitability/.test(one.textContent) && one.querySelector('[data-frame]'));
    const at = Array.from(figure.querySelectorAll('[data-frame] [data-marker]')).map((m) => m.getBoundingClientRect());
    const apart = at.slice(1).map((box, k) => Math.hypot(box.x - at[k].x, box.y - at[k].y) / box.width);
    const data = C.suitabilityMapData(app.derived.interpretations, {});
    return { pegs: at.length, apart: Math.min(...apart), caption: figure.querySelector('figcaption').textContent
      .startsWith(data.caption), labels: new Set(Array.from(figure.querySelectorAll('[data-peg]'))
      .map((t) => t.getAttribute('data-peg'))).size };
  });
  check('the soundings page draws the map the report prints, framed on its pegs',
    drill.pegs === 3 && drill.labels === 3 && drill.apart > 2 && drill.caption, JSON.stringify(drill));

  /* sixty pegs printed their ranks and scores through each other, and a sounding
   * named after the place it stands at ran out of the frame on both sides */
  const crowded = (width) => {
    const { charts, core: C } = window.GWT;
    const survey = (across, up, long) => {
      const points = Array.from({ length: across * up }, (_, k) => {
        const label = 'VES ' + (k + 1) + (!k ? long : ''), text = label + '\nRank ' + (k + 1) + ', weighted 50';
        return { label, easting: 710000 + 60 * (k % across), northing: 950000 + 60 * Math.floor(k / across), value: 50,
          rank: k + 1, recommended: !k, text: text + '\nGood suitability', compact_text: text };
      });
      const svg = charts.suitabilityMap({ title: 'Drill-target suitability', cmap: 'RdYlGn', grid: null, tie_note: '',
        note: '', levels: C.linspace(0, 100, 11), cbar_label: 'Drilling suitability', legend: [], points,
        extent: C.mapExtent(points) }, { zone: 28, width });
      document.body.append(svg);
      const host = svg.querySelector('[data-frame]'), [wide, high] = host.getAttribute('data-frame').split(' ').map(Number);
      const boxes = {}, rows = {};
      host.querySelectorAll('text[data-peg]').forEach((t) => {
        const b = t.getBBox(), name = t.getAttribute('data-peg'), was = boxes[name] || [Infinity, Infinity, 0, 0];
        boxes[name] = [Math.min(was[0], b.x), Math.min(was[1], b.y), Math.max(was[2], b.x + b.width),
          Math.max(was[3], b.y + b.height)];
        rows[name] = (rows[name] || 0) + 1;
      });
      const all = Object.values(boxes);
      const out = { named: all.length, more: Object.keys(rows).filter((name) => rows[name] > 1).length,
        names: host.getAttribute('data-labels') === 'names',
        off: all.filter((b) => b[0] < 0 || b[1] < 0 || b[2] > wide || b[3] > high).length,
        over: all.filter((a, i) => all.some((b, j) => j > i && Math.min(a[2], b[2]) - Math.max(a[0], b[0]) > 1 &&
          Math.min(a[3], b[3]) - Math.max(a[1], b[1]) > 3)).length,
        /* the smallest letters, in pixels at the width asked for */
        least: Math.min(...Array.from(svg.querySelectorAll('text')).map((t) => {
          const m = t.getScreenCTM();
          return Number(t.getAttribute('font-size')) * Math.hypot(m.a, m.b);
        })) * width / svg.getBoundingClientRect().width };
      svg.remove();
      return out;
    };
    return { dense: survey(10, 6, ''), few: survey(3, 2, ''),
      long: survey(3, 2, ' behind the Community Health Centre and Maternity Ward of Upper Kpanguma') };
  };
  const surveys = await page.evaluate(crowded, 640);
  await page.setViewportSize({ width: 390, height: 900 });
  const onPhone = (await page.evaluate(crowded, 324)).dense;
  await page.setViewportSize({ width: 1360, height: 900 });
  check('a survey too dense for ranks and scores has the names of its points, none over another',
    surveys.dense.names && surveys.dense.named >= 50 && surveys.dense.more === 1 && !surveys.dense.over &&
    !surveys.few.names && surveys.few.more === 6, JSON.stringify(surveys));
  check('on a phone such a survey keeps to letters of 8 px, and names the points that have room',
    onPhone.least > 7.9 && onPhone.names && onPhone.named >= 8 && !onPhone.over && !onPhone.off,
    JSON.stringify(onPhone));
  check('the long name of a sounding stays on the map', !surveys.long.off && surveys.long.named === 6,
    JSON.stringify(surveys.long));

  /* four dots on a map of the country say nothing without their names, and a
   * name is read off a marker by resting the pointer on it */
  await page.evaluate(() => {
    const { app, core: C } = window.GWT;
    Object.assign(app.derived, { portfolioLedgers: [], portfolioWorks: [],
      portfolio: [['Kandeh Town', 8.36, -13.05], ['Tawopaneh', 9.0, -12.4], ['Mabang', 8.5, -12.2], ['Komende', 8.0, -11.3]]
        .map(([community, lat, lon]) => {
          const at = C.geographicToUtm(lat, lon);
          return { community, easting: at.easting, northing: at.northing, utm_zone: at.zone, status: 'successful' };
        }) });
  });
  await settle('portfolio');
  const names = await page.$$eval('#page-host text[data-kind="point"]', (all) => all.map((t) => t.getAttribute('data-name')));
  const hover = [];
  for (const mark of await page.$$('#page-host [data-frame] [data-marker]')) {
    await mark.hover({ timeout: 2000 }).catch(() => {});
    hover.push(await page.evaluate(() => {
      const title = document.querySelector('[data-marker]:hover title');
      return title ? title.textContent : 'nothing';
    }));
  }
  await page.evaluate(() => {
    Object.assign(window.GWT.app.derived, { portfolio: null, portfolioLedgers: null, portfolioWorks: null });
  });
  const four = 'Kandeh Town,Komende,Mabang,Tawopaneh';
  check('the portfolio map names its boreholes, and a marker says its name under the pointer',
    names.sort().join() === four && hover.sort().join() === four, JSON.stringify({ names, hover }));

  /* water points in every corner leave no room for the inset, and then the
   * caption says nothing of one */
  await page.evaluate(() => {
    const { app, core: C } = window.GWT, at = app.siteLatLon(), north = 6.4 / 111.32;
    const east = north / Math.cos(at.lat * Math.PI / 180);
    app.derived.waterPoints = C.parseWpdxRecords([[1, 1], [1, -1], [-1, 1], [-1, -1]].map(([x, y]) => (
      { lat_deg: at.lat + y * north, lon_deg: at.lon + x * east, status_clean: 'Functional' })), []);
  });
  await settle('site');
  const bare = await page.evaluate(() => {
    const figure = Array.from(document.querySelectorAll('#page-host figure'))
      .find((one) => one.querySelector('[data-marker="water point"]'));
    window.GWT.app.derived.waterPoints = null;
    return { marks: figure.querySelectorAll('[data-marker="water point"]').length,
      inset: figure.querySelectorAll('[data-furniture="inset"]').length,
      caption: figure.querySelector('figcaption').textContent.slice(0, 60),
      report: window.GWT.core.studyAreaCaption('Kuntolo', ['VES 1', 'VES 2'], 'VES 1', ['VES 1', 'VES 2'], false, false) };
  });
  check('a map with no room for the inset is not said to have one',
    bare.marks === 4 && bare.inset === 0 && /^Study area\. /.test(bare.caption) && bare.report ===
      'Study area at Kuntolo, with the survey points. The star is the recommended drilling point, VES 1.',
    JSON.stringify(bare));

  /* no border, no name with room and no thumbnail: the boundaries were credited
   * on this one all the same, on the map and in its caption */
  const island = await page.evaluate(() => {
    const { charts, core: C } = window.GWT, at = { lon: -13.03, lat: 7.93, label: 'Plantain Islands' };
    const corners = [[-1, -1], [-1, 1], [1, -1], [1, 1]].map(([x, y], n) => (
      { lon: at.lon + x * 0.025, lat: at.lat + y * 0.025, label: 'VES ' + (n + 1), kind: 'VES point' }));
    return [corners, corners.slice(0, 1)].map((points) => {
      const map = charts.studyAreaMap({ site: at, points, window: Object.assign({ radiusKm: 3, exact: true }, at) });
      const words = Array.from(map.querySelectorAll('text')).map((t) => t.textContent).join(' ').replace(/\s+/g, ' ');
      return [!!map.querySelector('[data-furniture="inset"]'), words.includes(C.phrase('maps.credit_boundaries')),
        map.getAttribute('data-boundaries') !== 'none', words.includes(C.phrase('maps.credit_basemap'))];
    });
  });
  check('the boundaries are credited only where one is in the picture',
    JSON.stringify(island) === '[[false,false,false,true],[true,true,true,true]]', JSON.stringify(island));

  /* the outline of the land runs from bank to bank where a wide river ends at
   * the sea: drawn as a shore it was a dam across the Sierra Leone River */
  const estuary = await page.evaluate(() => {
    const at = { lon: -13.0510, lat: 8.5640, label: 'Pepel' }, host = document.createElement('div');
    document.body.append(host);
    host.append(window.GWT.charts.studyAreaMap({ site: at, points: [],
      window: Object.assign({ radiusKm: 10, exact: true }, at) }));
    const map = host.querySelector('[data-box]'), shore = host.querySelector('[data-ground="coast"]');
    const [west, south, east, north] = map.getAttribute('data-box').split(' ').map(Number);
    const [wide, high] = map.getAttribute('data-frame').split(' ').map(Number);
    const on = ([lon, lat]) => {
      const spot = host.querySelector('svg').createSVGPoint();
      spot.x = (lon - west) / (east - west) * wide;
      spot.y = (north - lat) / (north - south) * high;
      return shore.isPointInStroke(spot);
    };
    const out = { mouth: [[-13.05355, 8.5669], [-13.04725, 8.5555], [-13.0407, 8.54375]].map(on),
      shore: [[-13.03935, 8.5389]].map(on) };
    host.remove();
    return out;
  });
  check('no shore is drawn across the mouth of a river, and the shore beside it is',
    !estuary.mouth.includes(true) && estuary.shore[0] === true, JSON.stringify(estuary));

  /* the lit district's name stood beside the star in the same red, and was read
   * as the site's */
  const kono = await page.evaluate(() => {
    const at = { lon: -10.97, lat: 8.64, label: 'Koidu' }, host = document.createElement('div');
    host.style.width = '600px';
    document.body.append(host);
    host.append(window.GWT.charts.siteMap({ title: 'Location map', site: at, width: 600,
      home: { name: 'Kono', districts: ['kono'] } }));
    const name = Array.from(host.querySelectorAll('text')).find((t) => t.textContent === 'Kono');
    const star = host.querySelector('[data-marker="site"]').getBoundingClientRect(), box = name.getBoundingClientRect();
    const x = star.x + star.width / 2, y = star.y + star.height / 2, scale = name.getScreenCTM().a;
    host.remove();
    return Math.hypot(Math.max(box.left - x, x - box.right, 0), Math.max(box.top - y, y - box.bottom, 0)) / scale;
  });
  check('a district is not named beside the star of a site', kono > 20, String(kono));

  /* a sounding farther off than the map reaches was left out of it without a
   * word, and the caption starred it all the same. A water point is not missed */
  const past = await page.evaluate(() => {
    const { charts, core: C } = window.GWT, at = { lon: -11.7383, lat: 7.9647, label: 'Bo' };
    const map = charts.studyAreaMap({ site: at, window: Object.assign({ radiusKm: 25, exact: true }, at), points: [
      { lon: -11.70, lat: 7.99, label: 'VES 1', kind: 'VES point' },
      { lon: -11.0, lat: 9.9, label: 'VES 3', kind: 'recommended point' },
      { lon: -11.1, lat: 9.8, label: 'WP 7', kind: 'water point' }] });
    const words = Array.from(map.querySelectorAll('text')).map((t) => t.textContent).join(' ').replace(/\s+/g, ' ');
    const caption = (marked, tie, inset, beyond) =>
      C.studyAreaCaption('Kuntolo', marked, 'VES 3', ['VES 3', 'VES 1'], tie, inset, beyond);
    return { said: words.includes(C.phrase('maps.note_beyond_the_map', { names: 'VES 3' })),
      beyond: map.getAttribute('data-beyond'), keyed: !!map.querySelector('[data-key="recommended point"]'),
      one: caption(['VES 1'], false, true, ['VES 3']), tie: caption(['VES 1'], true, true, ['VES 3']),
      both: caption([], true, false, ['VES 1', 'VES 3']) };
  });
  check('a sounding beyond the edge of the map is named under it, and not starred in the caption',
    past.said && past.beyond === '["VES 3"]' && !past.keyed && past.one === 'Study area at Kuntolo, with the ' +
      'survey points and its location in Sierra Leone inset. The recommended drilling point, VES 3, is beyond ' +
      'the edge of the map.' && past.tie.endsWith('so neither is starred. VES 3 is beyond the edge of the map.') &&
      past.both.startsWith('Study area at Kuntolo. VES 3 and VES 1 cannot be told apart') &&
      past.both.endsWith('VES 3 and VES 1 are beyond the edge of the map.'), JSON.stringify(past));

  /* a saved SVG is read by programs that paint an outline over its letters
   * whatever paint-order says; and a name pasted from Word can hold a
   * character that no XML file can */
  const files = await page.evaluate(async () => {
    const { app, charts, support: S } = window.GWT, real = S.download, got = { svg: null, docx: null };
    S.download = (name, data) => { got[name.split('.').pop()] = data; };
    try {
      app.store.set('site.community', 'Rokel\u000bSchool\uffff\ud800');
      const button = Array.from(document.querySelectorAll('#page-host figure button')).find((b) => b.textContent === 'SVG');
      got.page = button.closest('figure').querySelector('[data-frame]').ownerSVGElement;
      button.click();
      for (let tries = 0; tries < 50 && !got.svg; tries++) await new Promise((resolve) => setTimeout(resolve, 100));
      await app.buildReport('supervision');
      const at = app.siteLatLon(), title = 'Location map - ' + app.store.get('site.community');
      const map = charts.siteMap({ title, site: { lon: at.lon, lat: at.lat, label: app.store.get('site.community') } });
      got.png = await charts.toPng(map).then((png) => png.dataUrl.length > 1e4, (error) => error.message);
    } finally {
      S.download = real;
      app.store.set('site.community', 'Rokel');
    }
    const read = (text) => new DOMParser().parseFromString(text, 'application/xml');
    const svg = read(got.svg), outlines = Array.from(svg.querySelectorAll('use[stroke]'));
    const words = (root) => Array.from(root.querySelectorAll('text')).map((t) => t.textContent).join('|');
    const report = got.docx && read(new TextDecoder().decode(
      (await S.unzip(new Uint8Array(await new Response(got.docx).arrayBuffer())))['word/document.xml']));
    return { png: got.png, svg: !svg.querySelector('parsererror'), order: /paint-order/.test(got.svg), names: outlines.length,
      face: /^@font-face\{font-family:"Inter";/.test((svg.querySelector('style') || {}).textContent) &&
        svg.documentElement.getAttribute('font-family') === got.page.getAttribute('font-family'),
      under: outlines.every((use) => use.getAttribute('href') === '#' + use.nextSibling.id &&
        use.nextSibling.nodeName === 'text' && !use.nextSibling.getAttribute('stroke')),
      ids: new Set(outlines.map((use) => use.getAttribute('href'))).size === outlines.length,
      once: words(svg) === words(got.page),
      report: !!report && !report.querySelector('parsererror') && /RokelSchool/.test(report.documentElement.textContent) };
  });
  check('a saved SVG has its outlines under its letters, and each name once', files.svg && !files.order &&
    files.names > 5 && files.under && files.ids && files.once, JSON.stringify(files));
  check('a saved SVG takes the typeface it is laid out in with it', files.face, JSON.stringify(files));
  check('a character no XML file can hold stops neither a picture nor a report', files.png === true && files.report,
    JSON.stringify(files));
  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 5).join('\n'));
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} map checks passed`);
process.exit(failed.length ? 1 : 0);
