/* What the browser's charts promise a reader, whatever is plotted on them:
 * the key stands under the axes and never on the data, a fitted line ends at
 * the edge of its plot, no two pieces of text are written over one another,
 * nothing runs off the figure, and in a report the lettering is at least
 * 7 point at the width it is printed. Each figure is drawn as the page draws
 * it, as a phone does and as a report prints it. tests/test_chart_figures.py
 * holds the Python's figures to the same.
 *
 *     node tests/webapp/figures.mjs
 */
import { withPage } from './harness.mjs';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : '\n     ' + detail}`);
}

/* Runs in the page. Draws every figure at the page's width, or on the report's
 * palette and width, and returns what breaks a promise, by figure. */
async function faults(print) {
  const { app, charts, core: C } = window.GWT;
  const copy = (o) => JSON.parse(JSON.stringify(o));
  const found = {}, names = [];
  const host = document.createElement('div');
  host.style.cssText = 'position:absolute;left:0;top:0;z-index:9999';
  document.body.appendChild(host);

  /* an element's box with its corners turned as it is turned */
  const corners = (node, spare) => {
    const box = node.getBBox(), m = node.getCTM(), s = spare || 0;
    return [[box.x + s, box.y + s], [box.x + box.width - s, box.y + s],
      [box.x + box.width - s, box.y + box.height - s], [box.x + s, box.y + box.height - s]]
      .map(([x, y]) => [m.a * x + m.c * y + m.e, m.b * x + m.d * y + m.f]);
  };
  /* the line box of a text is taller than its letters, by this share of its
   * size at the top and at the foot */
  const SPARE = 0.16;
  const meet = (one, two) => [one, two].every((box) => [0, 1].every((k) => {
    const dx = box[k + 1][0] - box[k][0], dy = box[k + 1][1] - box[k][1];
    const size = Math.hypot(dx, dy) || 1;
    const along = (pts) => pts.map((pt) => (pt[0] * dx + pt[1] * dy) / size);
    const a = along(one), b = along(two);
    return Math.min(Math.max(...a), Math.max(...b)) - Math.max(Math.min(...a), Math.min(...b)) > 0.5;
  }));

  /* the ground on a figure is the ground the engine reads: each column in the
   * words of its layers and no deeper than its own sounding resolves, nothing
   * between two columns but what the engine joins, leaves open or fills there,
   * every contact from its one depth to its other, every resistivity on a
   * strip, and a key of what is drawn. Where nobody read any ground there is
   * no symbol of one. */
  const grounded = (svg, section, said) => {
    const { ground, depth_max_m: deep } = section;
    const nodes = (mark) => Array.from(svg.querySelectorAll(`[data-${mark}]`));
    const marked = (mark) => nodes(mark).map((n) => n.getAttribute(`data-${mark}`));
    const agree = (what, drawn, read) => {
      if (String(drawn) !== String(read)) said.push(`${what}: "${drawn}" drawn, "${read}" read`);
    };
    const [, top, , high] = svg.querySelector('[data-plot]').getAttribute('data-plot').split(' ').map(Number);
    const near = (what, drawn, read) => {
      if (drawn.length !== read.length || drawn.some((y, k) => Math.abs((y - top) / high * deep - read[k]) > 0.02)) {
        said.push(`${what}: ${drawn.map((y) => ((y - top) / high * deep).toFixed(2))} m drawn, ${read} m read`);
      }
    };
    const words = (symbol) => C.symbolLabel(symbol), layers = ground.columns.flat();
    const seen = layers.filter((layer) => layer.resolved), short = ground.resolved_m.filter((z) => z < deep);
    const read = ground.columns.filter((column) => column[0].symbol);
    agree('columns', marked('column'), read.map((column) => column.filter((l) => l.resolved).map((l) => words(l.symbol)).join('; ')));
    agree('ground between them', marked('between'), ground.fills.map((fill) => words(fill.symbol)));
    const joined = ground.contacts.filter((c) => !c.open), open = ground.contacts.length - joined.length;
    near('contacts', nodes('contact').filter((n) => n.getAttribute('data-contact') !== 'open')
      .flatMap((n) => n.getAttribute('d').match(/-?[\d.]+/g).map(Number).filter((v, k) => k % 2)),
      joined.flatMap((c) => c.line.map((at) => at[1])));
    agree('contacts left open', marked('contact').filter((kind) => kind === 'open').length, open);
    /* the key shows the question mark they end in as well */
    agree('question marks', marked('open').length, open + (open ? 1 : 0));
    agree('strips', marked('resistivity'), seen.map((l) => l.text));
    near('foot of the strips', nodes('resistivity').map((n) => Number(n.getAttribute('y')) + Number(n.getAttribute('height'))),
      seen.map((l) => l.bottom_m));
    near('top of what is not resolved', nodes('unresolved').map((n) => Number(n.getAttribute('y'))), short);
    agree('key', Array.from(svg.querySelectorAll('[data-key] text')).filter((t) => !t.closest('[data-open]'))
      .map((t) => t.textContent).join(' '), ground.key.join(' '));
    if (ground.columns.length < 6) agree('resistivities written', marked('number').length, layers.length);
    if (!read.length) agree('symbols where nobody read any ground', marked('pattern').length, 0);
  };

  const look = (name, svg, widthCm, section) => {
    if (!svg) { found[name] = ['not drawn']; return; }
    names.push(name);
    const said = [];
    const [, , width, height] = svg.getAttribute('viewBox').split(' ').map(Number);
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    host.appendChild(svg);
    const texts = Array.from(svg.querySelectorAll('text')).filter((t) => t.textContent.trim());
    const boxes = texts.map((t) => corners(t, Number(t.getAttribute('font-size')) * SPARE));
    texts.forEach((t, i) => {
      const outside = boxes[i].some(([x, y]) => x < -1 || y < -1 || x > width + 1 || y > height + 1);
      if (outside) said.push(`"${t.textContent}" runs off the figure`);
      const pt = Number(t.getAttribute('font-size')) * (widthCm / 2.54 * 72) / width;
      if (print && pt < 7) said.push(`"${t.textContent}" prints at ${pt.toFixed(1)} pt`);
      for (let j = i + 1; j < texts.length; j++) {
        if (meet(boxes[i], boxes[j])) said.push(`"${t.textContent}" is written over "${texts[j].textContent}"`);
      }
    });
    const plot = svg.querySelector('[data-plot]'), key = svg.querySelector('[data-key]');
    /* the figures drawn without axes: nothing to measure the key against */
    if ((!plot || !key) && !/^(Piper|Stiff|cost by|programme of|layered model|pseudo-section|layer section)/.test(name)) {
      said.push('no plot or no key found');
    }
    if (section) grounded(svg, section, said);
    /* the letters of a Piper diagram are clear of its three frames and of the
     * samples, and stand on the lines they cannot be clear of. The names of the
     * water types are clear of those lines too, where the figure has the room. */
    const across = (node) => {
      const [a, b] = [0, node.getTotalLength()].map((d) => node.getPointAtLength(d));
      const n = [(a.y - b.y) / node.getTotalLength(), (b.x - a.x) / node.getTotalLength()].map((v) => v * 0.6);
      return [[a.x - n[0], a.y - n[1]], [b.x - n[0], b.y - n[1]], [b.x + n[0], b.y + n[1]], [a.x + n[0], a.y + n[1]]];
    };
    const samples = Array.from(svg.querySelectorAll('[data-sample]')).map((mark) => corners(mark));
    const ways = Array.from(svg.querySelectorAll('[data-way]'));
    const sides = Array.from(svg.querySelectorAll('[data-outline]')).flatMap((frame) => {
      const turns = frame.getAttribute('d').split(/[ML]/).filter(Boolean).map((pt) => pt.trim());
      return turns.slice(1).map((pt, k) => {
        const side = document.createElementNS('http://www.w3.org/2000/svg', 'path');
        side.setAttribute('d', `M${turns[k]}L${pt}`);
        return across(side);
      });
    });
    if (/^Piper/.test(name)) {
      if (sides.length !== 10 || !samples.length) said.push(`${sides.length} sides and ${samples.length} samples`);
      texts.filter((t) => !t.closest('[data-key]')).forEach((t) => {
        /* the charge of an ion in the name of a side reaches the top of its line */
        const box = t.hasAttribute('transform') ? corners(t) : boxes[texts.indexOf(t)];
        if (sides.some((side) => meet(box, side))) said.push(`"${t.textContent}" stands on a side of a frame`);
        if (samples.some((mark) => meet(box, mark))) said.push(`"${t.textContent}" stands under a sample`);
        const struck = ways.filter((way) => meet(box, across(way)));
        if (struck.some((way) => !(way.compareDocumentPosition(t) & Node.DOCUMENT_POSITION_FOLLOWING))) {
          said.push(`a line runs over "${t.textContent}"`);
        }
        if (struck.length && t.hasAttribute('data-field') && width > 500 && samples.length === 3) {
          said.push(`"${t.textContent}" stands on a line`);
        }
      });
    }
    /* an axis, or a scale of colour, has at least two numbers that can be
     * read, and each is written once and rightly. A layer section is of one
     * peg and has nothing across it, and the spacings of a pseudo-section
     * stand at their logarithm. */
    const axes = { x: [], y: [], scale: [] };
    svg.querySelectorAll('[data-tick]').forEach((t) => {
      const [axis, value] = t.getAttribute('data-tick').split(' ');
      axes[axis].push([t.textContent, Number(value)]);
    });
    Object.keys(axes).forEach((axis) => {
      const words = axes[axis].map((t) => t[0]), values = axes[axis].map((t) => t[1]);
      const bare = !words.length && (!plot || axis === 'scale' || (axis === 'x' && /^layer section/.test(name)));
      if (words.length < 2 && !bare) said.push(`numbers on the ${axis} axis: ${words}`);
      if (new Set(words).size < words.length) said.push(`a number is written twice on the ${axis} axis: ${words}`);
      const step = Math.min(...values.slice(1).map((v, k) => Math.abs(v - values[k])));
      words.forEach((word, k) => {
        const number = Number(word.replace(/[,%]/g, ''));
        const read = axis === 'y' && /^pseudo-section/.test(name) ? Math.log10(number) : number;
        if (Math.abs(read - values[k]) > step / 100) said.push(`"${word}" stands at ${values[k]} on the ${axis} axis`);
      });
    });
    /* the name of a sounding stands clear of the ground, walked a pixel at a
     * time, and of every peg, wherever on the line it is written */
    const pegs = Array.from(svg.querySelectorAll('[data-peg]')).filter((peg) => !peg.closest('[data-key]'));
    const surface = Array.from(svg.querySelectorAll('[data-ground]')).flatMap((line) =>
      Array.from({ length: Math.ceil(line.getTotalLength()) }, (_, d) => line.getPointAtLength(d)));
    svg.querySelectorAll('[data-station]').forEach((label) => {
      const box = corners(label, SPARE * Number(label.getAttribute('font-size')));
      if (surface.some((at) => at.x > box[0][0] && at.x < box[1][0] && at.y > box[0][1] && at.y < box[2][1])) {
        said.push(`"${label.textContent}" is written on the ground`);
      }
      if (pegs.some((peg) => meet(box, corners(peg)))) said.push(`"${label.textContent}" is written on a peg`);
    });
    if (plot) {
      const [left, top, w, h] = plot.getAttribute('data-plot').split(' ').map(Number);
      plot.querySelectorAll('path,line').forEach((node) => {
        /* a mark on the edge stands over it by its own radius; a line may not */
        if (node.tagName === 'path' && node.getAttribute('fill') !== 'none') return;
        const b = node.getBBox();
        if (b.x < left - 1 || b.y < top - 1 || b.x + b.width > left + w + 1 || b.y + b.height > top + h + 1) {
          said.push('a line leaves the plot: ' + node.outerHTML.slice(0, 120));
        }
      });
      if (key && key.childNodes.length && key.getBBox().y < top + h + 17) said.push('the key is on the plot');
      /* every mark of the key is on the plot, in its colour and with its dash,
       * and not as a line that has nowhere to go. A mark in the neutral colour
       * stands for those of every series, and the symbols of the ground are
       * held to the ground itself. */
      const ink = (node, what) => node.getAttribute(what) || 'none', neutral = charts.palette().neutral;
      const drawn = Array.from(plot.querySelectorAll('path,line,rect,circle')).filter((node) => {
        const b = node.getBBox();
        return !/NaN/.test(node.getAttribute('d')) && (b.width > 0 || b.height > 0);
      });
      const chart = key && !/^(layered model|section|ground profile)/.test(name);
      Array.from(chart ? key.querySelectorAll('path,line,rect,circle') : []).forEach((mark) => {
        const line = ink(mark, 'fill') === 'none', what = line ? 'stroke' : 'fill';
        if ([ink(mark, 'stroke'), ink(mark, 'fill')].includes(neutral) && ink(mark, 'stroke-dasharray') === 'none') return;
        if (!drawn.some((node) => ink(node, what) === ink(mark, what) && (line
          ? ink(node, 'stroke-dasharray') === ink(mark, 'stroke-dasharray')
          : ink(node, 'stroke') === ink(mark, 'stroke') || node.tagName === 'rect'))) {
          said.push(`the key shows a mark that is not on the plot: ${mark.outerHTML.slice(0, 150)}`);
        }
      });
      /* the resistivity of a layer is written beside the model's line: inside
       * the frame, and with no part of the line, walked a pixel at a time,
       * running through it */
      const model = plot.querySelector('[data-model]');
      if (model) {
        const walk = Array.from({ length: Math.ceil(model.getTotalLength()) }, (_, d) => model.getPointAtLength(d));
        const written = Array.from(plot.querySelectorAll('text'));
        if (written.length < 2) said.push('the layers carry no resistivity');
        written.forEach((t) => {
          const b = t.getBBox(), spare = Number(t.getAttribute('font-size')) * 0.16;
          if (b.x < left || b.x + b.width > left + w || b.y + spare < top - 1 || b.y + b.height - spare > top + h + 1) {
            said.push(`"${t.textContent}" crosses the frame`);
          }
          if (walk.some((at) => at.x > b.x - 1 && at.x < b.x + b.width + 1 && at.y > b.y + spare &&
              at.y < b.y + b.height - spare)) said.push(`the line runs through "${t.textContent}"`);
        });
      }
    }
    if (said.length) found[name] = said;
    svg.remove();
  };
  /* what a figure has to say, however its lines are broken */
  const says = (name, svg, words) => {
    const read = Array.from(svg.querySelectorAll('text')).map((t) => t.textContent).join(' ');
    if (!read.includes(words)) found[name] = (found[name] || []).concat(`does not say "${words}"`);
  };
  /* the model of a sounding beside the ground its layers are read as */
  const readPanel = (name, model, interp, widthCm) => {
    const svg = charts.layeredModel(model, { maxDepth: C.modelDepthM(model, interp.investigation_depth_m),
      investigationDepth: interp.investigation_depth_m, interpretation: interp });
    const words = C.layerSymbols(model, interp).map(C.symbolLabel);
    const column = svg.querySelector('[data-column]').getAttribute('data-column');
    const key = Array.from(svg.querySelectorAll('[data-key] text')).map((t) => t.textContent).join(' ');
    look(name, svg, widthCm);
    if (column !== words.join('; ') || key !== words.filter((w, k) => words.indexOf(w) === k).join(' ')) {
      found[name] = (found[name] || []).concat(`"${column}" and the key "${key}" for "${words.join('; ')}"`);
    }
  };
  const still = { hover: false };
  /* groups of water points with a curve of survival each, a little apart */
  const judged = (labels) => labels.map((label, g) => ({ judged: true, label, n: 6, last_days: 1200,
    steps: [0, 1, 2, 3, 4].map((k) => ({ days: k ? 300 * k - 9 * g : 0, survival: 1 - (0.15 + 0.01 * g) * k,
      lower: k ? 0.9 - 0.2 * k : null, upper: k ? 1 - 0.1 * k : null, censored: k === 2 ? 1 : 0 })) }));

  if (print) charts.usePrintPalette(true);
  try {
    for (const [sample, rates] of [['kuntolo', [1.5, 2.2, 3.0]], ['dr_timbo', null]]) {
      await app.loadSample(sample);
      for (let i = 0; i < 400 && (app.recomputeState.running || !app.derived.analysis); i++) {
        await new Promise((r) => setTimeout(r, 25));
      }
      const test = app.derived.test;
      let analysis = app.derived.analysis;
      look(`${sample} overview`, charts.testOverview(test, analysis, still), 15);
      /* a sheet that gave no reading, and one that gave its recovery alone */
      const alone = Object.assign(copy(test), { steps: [], pumping_duration_min: null });
      const unread = Object.assign(copy(alone), { recovery_time_min: null, recovery_level_m: null });
      [['no reading', unread, 'started'], ['the recovery alone', alone, 'stopped']].forEach(([what, sheet, since]) => {
        const name = `${sample} overview, ${what}`, svg = charts.testOverview(sheet, null, still);
        look(name, svg, 15);
        says(name, svg, `Time since pumping ${since} (min)`);
        says(name, svg, C.phrase('pumping.no_readings_drawn'));
      });
      if (charts.stepDrawdown(unread, still)) found[`${sample} step curves, no reading`] = ['drawn from nothing'];
      if (rates) {
        look(`${sample} step curves`, charts.stepDrawdown(test, still), 15);
        const pumped = copy(test);
        rates.forEach((rate, i) => { pumped.steps[i].discharge_m3_per_h = rate; });
        const cfg = app.config();
        analysis = C.analysePumpingTest(pumped, cfg.pumping || cfg);
        look(`${sample} step test`, charts.stepTest(analysis, still), 15);
      }
      if (analysis.cooper_jacob) look(`${sample} Cooper-Jacob`, charts.cooperJacob(analysis, still), 15);
      if (analysis.recovery) look(`${sample} recovery`, charts.recovery(analysis, still), 15);
      if (analysis.diagnostic) {
        look(`${sample} diagnostic`, charts.diagnostic(analysis, still), 15);
        const named = copy(analysis);
        named.diagnostic.regimes = [['wellbore_storage', 1, 4], ['storage_ending', 4, 6], ['radial_flow', 6, 12],
          ['no_flow_boundary', 12, 30]].map(([key, a, b]) => ({ key, start_min: a, end_min: b }));
        look(`${sample} diagnostic, regimes named`, charts.diagnostic(named, still), 15);
      }
    }
    /* a well that hardly moves, and one drawn down a long way: its test with
     * the drawdowns that many times as large, or two minutes of it */
    const timbo = app.derived.test, cfg = app.config();
    const drawn = (times, minutes) => {
      const other = copy(timbo), fall = (levels) => levels.map((level) => (
        timbo.static_water_level_m + (level - timbo.static_water_level_m) * times));
      other.steps.forEach((step) => {
        const kept = step.time_min.filter((t) => !minutes || (t >= minutes[0] && t <= minutes[1])).length;
        const from = step.time_min.findIndex((t) => !minutes || t >= minutes[0]);
        step.water_level_m = fall(step.water_level_m).slice(from, from + kept);
        step.time_min = step.time_min.slice(from, from + kept);
      });
      other.recovery_level_m = fall(other.recovery_level_m);
      return C.analysePumpingTest(other, cfg.pumping || cfg);
    };
    [['a hundredth', drawn(0.01)], ['a thousandth', drawn(0.001)], ['three times', drawn(3)],
      ['twenty minutes', drawn(1, [20, 45])]].forEach(([much, analysis]) => {
      [['overview', charts.testOverview(analysis.test, analysis, still)], ['Cooper-Jacob', charts.cooperJacob(analysis, still)],
        ['recovery', charts.recovery(analysis, still)], ['diagnostic', analysis.diagnostic && charts.diagnostic(analysis, still)],
      ].forEach(([what, svg]) => svg && look(`${what}, the drawdown ${much}`, svg, 15));
    });
    /* a level that nearly holds: its line meets zero drawdown at 10 to the
     * power of -400 minutes, and was drawn from there */
    const minutes = [1, 2, 3, 5, 7, 10, 15, 20, 30, 45, 60, 90, 120, 180, 240, 300, 360];
    [[20, 0.05], [12, 0.03]].forEach(([reached, slope]) => {
      const held = copy(timbo), name = `Cooper-Jacob, ${reached} m and ${slope} m a log cycle`;
      held.recovery_time_min = held.recovery_level_m = null;
      Object.assign(held.steps[0], { time_min: minutes, discharge_m3_per_h: 2,
        water_level_m: minutes.map((t) => held.static_water_level_m + reached + slope * Math.log10(t)) });
      const analysis = C.analysePumpingTest(held, cfg.pumping || cfg);
      look(name, charts.cooperJacob(analysis, still), 15);
      if (analysis.cooper_jacob.intercept_t0_min !== 0) found[name] = (found[name] || []).concat('t0 is a number here');
    });
    /* a strong borehole: the marks of its specific drawdown are 0.0005 day/m²
     * apart, and rounded to three decimals two of them were one number */
    const strong = Object.assign(copy(timbo), { test_type: 'step', recovery_time_min: null, recovery_level_m: null });
    strong.steps = [[12, 0.55], [24, 1.25], [36, 2.1]].map(([rate, reached], k) => Object.assign(copy(timbo.steps[0]), {
      label: `Step ${k + 1}`, step_number: k + 1, discharge_m3_per_h: rate, time_min: [1, 5, 10, 30, 60],
      water_level_m: [0.8, 0.9, 0.95, 0.99, 1].map((part) => strong.static_water_level_m + part * reached) }));
    look('step test, a strong borehole', charts.stepTest(C.analysePumpingTest(strong, cfg.pumping || cfg), still), 15);
    const { sample: water, estimate } = app.derived;
    const varied = (id, times) => {
      const other = copy(water);
      other.sample_id = id;
      other.results.forEach((r) => Object.keys(times).forEach((ion) => {
        if (r.parameter.toLowerCase().includes(ion)) r.value *= times[ion];
      }));
      return other;
    };
    const saline = varied('Saline', { sodium: 9, chloride: 30 }), hard = varied('Hard', { calcium: 6 });
    look('Piper', charts.piper([water]), 13);
    look('Piper, three waters', charts.piper([water, saline, hard]), 13);
    look('Piper, on the narrowest phone', charts.piper([water, saline], { width: 380 }), 13);
    look('Stiff', charts.stiff(water), 11);
    look('Stiff, saline', charts.stiff(saline), 11);
    /* a name out of a register can be any length, and hold no space */
    const school = 'Kuntolo Roman Catholic Primary School handpump borehole, wet season 2026';
    [school, school.replace(/ /g, '_')].forEach((id) => {
      const named = varied(id, {}), how = id.includes(' ') ? 'long name' : 'long name in one word';
      const alone = copy(timbo), site = Object.assign({}, alone.site, { community: id });
      const elsewhere = Object.assign(alone, { borehole_ref: 'KTL-01 (school borehole)', site });
      const model = C.layeredModel([420, 95, 1800], [2.5, 18], { sounding_id: id });
      [['Stiff', 11, () => charts.stiff(named)], ['Piper', 13, () => charts.piper([named, saline])],
        ['overview', 15, () => charts.testOverview(elsewhere, null, still)],
        ['layer section', 15, () => charts.modelPseudosection(model, { investigationDepth: 40 })],
        ['survival', 15, () => charts.survivalCurves(judged([id, 'Afridev']), {})],
      ].forEach(([what, widthCm, draw]) => look(`${what}, ${how}`, draw(), widthCm));
    });
    look('cost by stage', charts.costBreakdown(estimate, { mode: 'stage' }), 15);
    look('cost by category', charts.costBreakdown(estimate, { mode: 'category' }), 15);
    const curve = Array.from({ length: 101 }, (_, k) => 9000 + 8 * k + 0.12 * k * k);
    [['apart', curve[3], curve[84]], ['at the left', curve[0] - 300, curve[0] + 60],
      ['at the right', curve[97], curve[100] + 40], ['together', curve[60], curve[60] + 3]]
      .forEach(([where, boq, budget]) => look(`cost curve, marks ${where}`, charts.costDistribution(curve,
        [['Bill of quantities', boq], ['Planning budget', budget]], { title: 'Cost of a completed borehole' }), 15));
    [1, 5, 40, 200].forEach((n) => look(`programme of ${n}`, charts.programmeGantt({
      n_attempted: n, n_successful: Math.ceil(n * 0.8), well_estimate: { inputs: { crew_days: 6 } } }), 15));

    const band = [18, 25, 33];
    look('depth calibration', charts.depthCalibration({ points: [
      { band, predicted: 24, found: 22, total_depth_m: 40, check: 'inside' },
      { band, predicted: 24, found: 12, total_depth_m: 40, check: 'shallower' },
      { band, predicted: 24, found: null, total_depth_m: 40, check: 'unreached_allowed' },
      { band, predicted: null, found: 27, total_depth_m: 40, check: 'inside' }] }), 15);
    look('reliability', charts.reliabilityDiagram({ bins: [[3, 0], [2, 0.3], [0, null], [4, 0.8], [2, 1]]
      .map(([n, observed], k) => ({ n, observed, low: k / 5, mean_p: k / 5 + 0.1 })) }), 15);
    look('survival', charts.survivalCurves(judged(['India Mark II', 'Afridev']), {}), 15);

    await app.loadSample('rokel');
    for (let i = 0; i < 1200 && (app.recomputeState.running || !(app.derived.inversions || []).length); i++) {
      await new Promise((r) => setTimeout(r, 25));
    }
    app.derived.inversions.filter(Boolean).forEach((result) => {
      const id = result.model.sounding_id || result.sounding_id;
      const sounding = app.derived.soundings.find((s) => s.sounding_id === id);
      const fan = [0.85, 1, 1.15].map((f) => Array.from(result.rho_calc, (rho) => rho * f));
      look(`sounding ${id}`, charts.vesCurve(result, { hover: false, sounding }), 15);
      look(`sounding ${id}, with its fan`, charts.vesCurve(result, { hover: false, sounding, fan }), 15);
      look(`layered model ${id}`, charts.layeredModel(result.model,
        { maxDepth: C.modelDepthM(result.model, 40), investigationDepth: 40 }), 9);
      const interp = app.derived.interpretations.find((i) => i.sounding_id === id);
      readPanel(`layered model ${id}, read as ground`, result.model, interp, 9);
    });
    /* readings close to one another, on a few spacings close to one another:
     * 1, 2 and 5 are not on such an axis, or on the scale of its colours */
    const [first] = app.derived.inversions.filter(Boolean);
    [[206, 342, 1.5, 100], [110, 181, 1.5, 100], [520, 948, 30, 45], [11, 18, 11, 18], [99.9, 100.2, 1.5, 100],
      [5400, 9100, 60, 95], [12000, 12100, 1.5, 100], [0.31, 0.47, 1.5, 100]].forEach(([low, high, near, far]) => {
      const n = 9, across = (a, b) => Array.from({ length: n }, (_, k) => a * Math.pow(b / a, k / (n - 1)));
      const ab2 = across(near, far), rho = across(low, high);
      const sounding = (id, easting) => ({ sounding_id: id, ab2, mn: ab2.map(() => 0.5), rho_app: rho, array_type: 'schlumberger',
        site: { easting, northing: 1000000, elevation_m: 70, utm_zone: null } });
      look(`sounding of ${low} to ${high} ohm-m over ${near} to ${far} m`, charts.vesCurve(
        Object.assign(copy(first), { ab2, rho_obs: rho, rho_calc: rho }), { hover: false, sounding: sounding('VES 1', 0) }), 15);
      look(`pseudo-section of ${low} to ${high} ohm-m over ${near} to ${far} m`, charts.apparentPseudosection(
        C.pseudosectionGeometry([sounding('VES 1', 178000), sounding('VES 2', 178060)], null)), 15);
    });
    /* models whose figures have little room: a resistive top layer, thin
     * layers one on another with the band and the depth of investigation
     * written on the panel as well, and one with nothing clear beside it */
    [['resistive', [1450, 310, 95, 4200], [0.9, 3.4, 13], 50, null],
      ['falling', [4200, 1500, 300, 60, 20], [0.6, 0.8, 1, 30], 30, [22, 28]],
      ['rising', [20, 60, 300, 1500, 4200], [0.6, 0.8, 1, 30], 30, [22, 28]],
      ['crowded', [100, 2000, 90, 3000, 80, 2500, 70, 2800], [0.5, 0.5, 0.6, 0.7, 0.4, 0.5, 0.6], 40, null],
      ['even', [300, 310, 305], [3, 20], 40, null]].forEach(([name, rho, h, doi, drillBand]) => {
      const model = C.layeredModel(rho, h);
      look(`layered model, ${name}`, charts.layeredModel(model,
        { maxDepth: C.modelDepthM(model, doi), investigationDepth: doi, drillBand }), 9);
      look(`layer section, ${name}`, charts.modelPseudosection(model, { investigationDepth: doi }), 15);
    });

    /* the figures along the survey line: a walked line, one with a gap too
     * wide to join, one with a short sounding (AB/2 of 40 m, where the others
     * have 100 m), one with pegs almost together and stations nobody levelled,
     * one over a hill with names far wider than the ground between the pegs,
     * and one with more pegs than there is room for */
    const E = 178000, N = 1000000;
    [['a walked line', [['VES 1', 0, 0, 84, [1450, 310, 95, 4200], [0.9, 3.4, 13]],
      ['VES 2', 70, 24, 81.5, [1200, 280, 60, 3900], [1.2, 4.1, 21]],
      ['VES 3', 165, 60, 78, [420, 45, 52, 3600], [1.6, 6.5, 24]],
      ['VES 4', 260, 90, 79.2, [260, 24, 210, 1100], [1.4, 9, 12]], ['VES 5', 340, 118, 83.4, [350, 75, 5200], [2.4, 9.5]]]],
    ['a gap left open', [['VES 1', 0, 0, 70, [320, 60, 4200], [2.5, 16]], ['VES 2', 100, 0, 71, [320, 60, 4200], [2.5, 14]],
      ['VES 3', 1000, 0, 64, [320, 60, 4200], [2.5, 12]]]],
    ['a short sounding', [['VES 1', 0, 0, 70, [900, 120, 3000], [3, 20]],
      ['VES 2', 90, 0, 71, [900, 150, 3200], [3, 28], 40], ['VES 3', 190, 0, 72, [900, 60, 1500, 3000], [3, 6, 14]]]],
    ['close pegs', [['VES 1', 0, 0, 70, [320, 60, 4200], [2.5, 16]], ['VES 2', 12, 0, null, [320, 60, 4200], [2.5, 14]],
      ['Kuntolo school', 200, 0, 64, [320, 60, 4200], [2.5, 12]],
      ['Kuntolo market', 215, 4, 66, [3200, 60, 4200], [0.5, 12]]]],
    ['wide names', [0, 57, 105, 142, 197, 249, 295].map((e, k) => [`Rokel primary school VES ${k + 1}`, e, 0,
      [64, 65, 80, 79, 78, 66, 64][k], [320, 60, 4200], [2.5, 12 + k]])],
    ['twelve pegs', Array.from({ length: 12 }, (_, k) => [`VES ${k + 1}`, 60 * k, 0, 70 + 3 * Math.sin(k),
      [900 + 100 * k, 200 + 10 * k, 40 + 6 * k, 4200], [0.7 + 0.1 * k, 3 + 0.4 * k, 9 + k]])],
    ].forEach(([name, stations]) => {
      const soundings = stations.map(([id, e, n, z, , , longest]) => {
        const ab2 = [1, 1.5, 2, 3, 4, 6, 8, 10, 15, 20, 25, 32, 40, 50, 65, 80, 100].filter((v) => v <= (longest || 100));
        return { sounding_id: id, ab2, mn: ab2.map(() => 0.5), rho_app: ab2.map((v, k) => 100 + 10 * k),
          array_type: 'schlumberger', site: { easting: E + e, northing: N + n, elevation_m: z, utm_zone: null } };
      });
      const interps = stations.map(([id, , , , rho, h], k) => C.interpretModel(soundings[k],
        C.layeredModel(rho, h, { sounding_id: id, fit_error_percent: 0.5 })));
      const section = C.geoelectricSectionGeometry(interps, {});
      look(`section, ${name}`, charts.geoelectricSection(section), 15, section);
      const unread = C.geoelectricSectionGeometry(interps.map((i) => Object.assign({}, i, { layers: [] })), {});
      look(`section, ${name}, not interpreted`, charts.geoelectricSection(unread), 15, unread);
      look(`ground profile, ${name}`, charts.groundProfile(C.groundProfileData(interps)), 15);
      look(`pseudo-section, ${name}`, charts.apparentPseudosection(
        C.pseudosectionGeometry(soundings, C.traverseProfile(interps))), 15);
      if (stations.length < 6) interps.forEach((i) => readPanel(`layered model, ${name}, ${i.sounding_id}`, i.model, i, 9));
    });
  } finally {
    if (print) charts.usePrintPalette(false);
    host.remove();
  }
  return { names, found };
}

await withPage(async (page, base, consoleErrors) => {
  for (const [where, width, print] of [['on the page', 1360, false], ['on a phone', 390, false],
    ['in a report', 1360, true]]) {
    await page.setViewportSize({ width, height: 900 });
    await page.goto(base + '/index.html', { waitUntil: 'load' });
    await page.waitForFunction(() => window.GWT && window.GWT.app);
    await page.evaluate(async () => {
      await window.GWT.app.loadSample('dr_timbo');
      window.GWT.app.goto('pumping');
    });
    await page.waitForFunction(() => window.GWT.charts, null, { timeout: 60000 });
    const { names, found } = await page.evaluate(faults, print);
    check(`${where}: every figure was drawn (${names.length})`, names.length >= 60, names.join(', '));
    names.concat(Object.keys(found).filter((n) => !names.includes(n))).forEach((name) => {
      check(`${where}: ${name}`, !found[name], (found[name] || []).slice(0, 6).join('\n     '));
    });
  }
  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 5).join('\n'));
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} figure checks passed`);
process.exit(failed.length ? 1 : 0);
