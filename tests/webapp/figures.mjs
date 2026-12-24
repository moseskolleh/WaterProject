/* What the browser's charts promise a reader, whatever is plotted on them:
 * the key stands under the axes and never on the data, a fitted line ends at
 * the edge of its plot, no two pieces of text are written over one another,
 * nothing runs off the figure, and in a report the lettering is at least
 * 7 point at the width it is printed. Each figure is drawn as the page draws
 * it, as a phone does and as a report prints it. tests/test_chart_figures.py
 * holds the Python's figures to the same. The desktop's Depth Spine draws the
 * two diagrams of a water itself (ui/depth-spine), and they are held to the
 * browser's here, from the build in the package.
 *
 *     node tests/webapp/figures.mjs
 */
import { execFileSync } from 'node:child_process';

import { withPage } from './harness.mjs';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : '\n     ' + detail}`);
}

/* Runs in the page. What is wrong with the lettering of a figure: a text that
 * runs off it or is written over another, one on a Piper diagram that is not
 * clear of what is drawn, and the name of a sounding on the ground or a peg. */
function lettering(svg, piper) {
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
  const said = [], [, , width, height] = svg.getAttribute('viewBox').split(' ').map(Number);
  const texts = Array.from(svg.querySelectorAll('text')).filter((t) => t.textContent.trim());
  const boxes = texts.map((t) => corners(t, parseFloat(getComputedStyle(t).fontSize) * SPARE));
  texts.forEach((t, i) => {
    const outside = boxes[i].some(([x, y]) => x < -1 || y < -1 || x > width + 1 || y > height + 1);
    if (outside) said.push(`"${t.textContent}" runs off the figure`);
    for (let j = i + 1; j < texts.length; j++) {
      if (meet(boxes[i], boxes[j])) said.push(`"${t.textContent}" is written over "${texts[j].textContent}"`);
    }
  });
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
    const turns = frame.getAttribute('d').split(/[MLZ]/).filter(Boolean).map((pt) => pt.trim());
    return turns.slice(1).map((pt, k) => {
      const side = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      side.setAttribute('d', `M${turns[k]}L${pt}`);
      return across(side);
    });
  });
  if (piper) {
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
  return said;
}

/* Runs in the page. What a Piper diagram of one water says: its words, without
 * the charges of the ions, which the desktop's leaves out, the water type
 * named in each quarter, and where each number and each mark stands, from the
 * middle of its frame in lengths of its side. */
function readPiper(svg) {
  const frames = Array.from(svg.querySelectorAll('[data-outline]')).map((path) => {
    const turns = path.getAttribute('d').split(/[MLZ]/).filter(Boolean).slice(1).map((pt) => pt.trim().split(' ').map(Number));
    return { middle: [0, 1].map((k) => turns.reduce((sum, pt) => sum + pt[k], 0) / turns.length),
      side: Math.hypot(turns[1][0] - turns[0][0], turns[1][1] - turns[0][1]) };
  });
  const placed = (node, frame) => {
    const b = node.getBBox(), { middle, side } = frames[frame];
    return [(b.x + b.width / 2 - middle[0]) / side, (b.y + b.height / 2 - middle[1]) / side];
  };
  const texts = Array.from(svg.querySelectorAll('text')).filter((t) => !t.closest('[data-key]'));
  const numbers = texts.filter((t) => /^\d+$/.test(t.textContent)), types = [];
  const names = texts.filter((t) => !numbers.includes(t) && !t.hasAttribute('data-field'))
    .map((t) => t.textContent.replace(/[⁺⁻²]/g, ''));
  texts.filter((t) => t.hasAttribute('data-field')).forEach((t) => {
    /* a name with a hyphen at its end goes on in the next line */
    if (!types.length || !types[types.length - 1].name.endsWith('-')) types.push({ name: '', lines: [] });
    const type = types[types.length - 1];
    type.name += t.textContent;
    type.lines.push(placed(t, 2));
  });
  const quarter = ({ lines }) => {
    const [x, y] = [0, 1].map((k) => lines.reduce((sum, at) => sum + at[k], 0) / lines.length);
    if (Math.abs(y) < Math.abs(x) * Math.sqrt(3)) return x < 0 ? 'left' : 'right';
    return y < 0 ? 'top' : 'bottom';
  };
  /* a mark of the diamond stands between those of the two triangles */
  const marks = Array.from(svg.querySelectorAll('[data-sample]')).sort((a, b) => a.getBBox().x - b.getBBox().x);
  return {
    names: names.filter((name) => name !== 'Piper diagram').sort().join('; '),
    types: types.map((type) => `${type.name} ${quarter(type)}`).sort().join('; '),
    numbers: numbers.map((t) => t.textContent).join(' '),
    /* four numbers on each side of a triangle, then on two of the diamond */
    places: numbers.map((t, i) => placed(t, [0, 0, 0, 1, 1, 1, 2, 2][Math.floor(i / 4)])),
    marks: marks.map((mark, i) => placed(mark, [0, 2, 1][i])),
  };
}

/* Runs in the page. The ions the desktop's Stiff diagram draws, down its left
 * side and up its right, read off the numbers under it. */
function readStiff(svg) {
  const number = (t) => Number(t.textContent.replace(/,/g, ''));
  const scale = Array.from(svg.querySelectorAll('text')).filter((t) => /^[\d,.]+$/.test(t.textContent))
    .map((t) => ({ at: Number(t.getAttribute('x')), meq: number(t) })).sort((a, b) => a.at - b.at);
  const zero = scale.find((mark) => mark.meq === 0).at, last = scale[scale.length - 1];
  const corners = svg.querySelector('path[fill-opacity]').getAttribute('d').split(/[MLZ]/).filter(Boolean)
    .map((pt) => Number(pt.split(' ')[0]));
  return { most: last.meq, inside: corners.every((x) => Math.abs(x - zero) <= last.at - zero + 0.5),
    drawn: corners.map((x) => Math.abs(x - zero) / (last.at - zero) * last.meq) };
}

/* The waters both are given: Dr Timbo's, and the same with some of its ions
 * that many times as strong, up to sea water. */
const WATERS = {
  'Dr Timbo': {},
  'hard water': { calcium: 6, bicarbonate: 5 },
  'soda water': { calcium: 0.4, sodium: 10, bicarbonate: 6 },
  'salt water': { sodium: 315, chloride: 435 },
  'sea water': { calcium: 29, magnesium: 234, sodium: 800, potassium: 800, chloride: 1054, sulfate: 399 },
};

/* The static page of the desktop's Depth Spine for each of the waters, and
 * the ions its diagrams are given, as readStiff has them. */
function spinePages(waters) {
  return JSON.parse(execFileSync(process.env.PYTHON || 'python', ['-c', `
import copy, json, sys
from dataclasses import replace
from groundwater.depth_spine import build_view, load, render_static
timbo, pages = load('dr_timbo'), {}
for name, times in json.loads(sys.argv[1]).items():
    water = copy.deepcopy(timbo.quality)
    for result in water.results:
        for ion in times:
            if ion in result.parameter.lower():
                result.value *= times[ion]
    view = build_view(replace(timbo, quality=water))
    meq = view['quality']['piper']['meq']
    pages[name] = {'html': render_static(view), 'ions': [meq[i] for i in ('naK', 'ca', 'mg', 'so4', 'hco3', 'cl')]}
print(json.dumps(pages))
`, JSON.stringify(waters)], { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 }));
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
    said.push(...lettering(svg, /^Piper/.test(name)));
    Array.from(svg.querySelectorAll('text')).filter((t) => t.textContent.trim()).forEach((t) => {
      const pt = Number(t.getAttribute('font-size')) * (widthCm / 2.54 * 72) / width;
      if (print && pt < 7) said.push(`"${t.textContent}" prints at ${pt.toFixed(1)} pt`);
    });
    const plot = svg.querySelector('[data-plot]'), key = svg.querySelector('[data-key]');
    /* the figures drawn without axes: nothing to measure the key against */
    if ((!plot || !key) && !/^(Piper|Stiff|cost by|programme of|layered model|pseudo-section|layer section)/.test(name)) {
      said.push('no plot or no key found');
    }
    if (section) grounded(svg, section, said);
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
      /* every mark of the key is on the plot, in its shape and colour and with
       * its dash, and not as a line that has nowhere to go. A mark in the
       * neutral colour stands for those of every series, and the symbols of
       * the ground are held to the ground itself. */
      const ink = (node, what) => node.getAttribute(what) || 'none', neutral = charts.palette().neutral;
      /* a triangle and one upside down differ in where their first side goes */
      const shape = (node) => {
        const d = node.getAttribute('d') || '', [, from, , to] = d.match(/-?[\d.]+/g) || [];
        const b = node.getBBox(), tick = node.tagName === 'line' && b.width === 0 && b.height < 12;
        return node.tagName + d.replace(/[^A-Z]/g, '') + (Number(to) > Number(from)) + (tick ? ' tick' : '');
      };
      const drawn = Array.from(plot.querySelectorAll('path,line,rect,circle')).filter((node) => {
        const b = node.getBBox();
        return !/NaN/.test(node.getAttribute('d')) && (b.width > 0 || b.height > 0);
      });
      const chart = key && !/^(layered model|section|ground profile)/.test(name);
      Array.from(chart ? key.querySelectorAll('path,line,rect,circle') : []).forEach((mark) => {
        const line = ink(mark, 'fill') === 'none', what = line ? 'stroke' : 'fill';
        const every = [ink(mark, 'stroke'), ink(mark, 'fill')].includes(neutral) && ink(mark, 'stroke-dasharray') === 'none';
        if (!drawn.some((node) => (every ? shape(node) === shape(mark) : ink(node, what) === ink(mark, what) && (line
          ? ink(node, 'stroke-dasharray') === ink(mark, 'stroke-dasharray')
          : node.tagName === 'rect' || (ink(node, 'stroke') === ink(mark, 'stroke') && shape(node) === shape(mark)))))) {
          said.push(`the key shows a mark that is not on the plot: ${mark.outerHTML.slice(0, 150)}`);
        }
      });
      /* and no two of its names stand beside the same mark */
      const marks = [];
      Array.from(chart ? key.childNodes : []).forEach((node, k, all) => {
        if (node.tagName === 'text') return;
        const how = [shape(node), ink(node, 'fill'), ink(node, 'stroke'), ink(node, 'stroke-dasharray')].join(' ');
        if (!k || all[k - 1].tagName === 'text') marks.push(how);
        else marks[marks.length - 1] += how;
      });
      if (new Set(marks).size < marks.length) said.push('two names in the key have the same mark');
      /* the resistivity of a layer is written beside the model's line, and the
       * name of a step beside its mark at the fitted one: inside the frame,
       * and with no part of the line, walked a pixel at a time, running
       * through it. A step's name is nearer to its own mark than to any other. */
      const model = plot.querySelector('[data-model]');
      if (model) {
        const walk = Array.from({ length: Math.ceil(model.getTotalLength()) }, (_, d) => model.getPointAtLength(d));
        const written = Array.from(plot.querySelectorAll('text'));
        const spots = Array.from(plot.querySelectorAll('circle')).map((c) => ['cx', 'cy', 'r'].map((a) => Number(c.getAttribute(a))));
        let named = 0;
        if (written.length < 2) said.push('nothing is written beside the line');
        written.forEach((t) => {
          const b = t.getBBox(), spare = Number(t.getAttribute('font-size')) * 0.16;
          if (b.x < left || b.x + b.width > left + w || b.y + spare < top - 1 || b.y + b.height - spare > top + h + 1) {
            said.push(`"${t.textContent}" crosses the frame`);
          }
          if (walk.some((at) => at.x > b.x - 1 && at.x < b.x + b.width + 1 && at.y > b.y + spare &&
              at.y < b.y + b.height - spare)) said.push(`the line runs through "${t.textContent}"`);
          const apart = spots.map(([x, y]) => Math.hypot(Math.max(b.x - x, x - b.x - b.width, 0),
            Math.max(b.y + spare - y, y - b.y - b.height + spare, 0)));
          if (apart.some((gap, k) => gap < spots[k][2])) said.push(`"${t.textContent}" is on a mark`);
          const nearest = apart.indexOf(Math.min(...apart));
          if (/^step |^\d+$/.test(t.textContent)) named += 1;
          if (spots.length && nearest !== named - 1) said.push(`"${t.textContent}" is by the mark of step ${nearest + 1}`);
        });
        if (named !== spots.length) said.push(`${named} of ${spots.length} marks are named`);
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
  const judged = (labels, censored = 1) => labels.map((label, g) => ({ judged: true, label, n: 6, last_days: 1200,
    steps: [0, 1, 2, 3, 4].map((k) => ({ days: k ? 300 * k - 9 * g : 0, survival: 1 - (0.15 + 0.005 * g) * k,
      lower: k ? 0.9 - 0.2 * k : null, upper: k ? 1 - 0.1 * k : null, censored: k === 2 ? censored : 0 })) }));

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
    /* a step test, of the rate of each step in m³/h and the drawdown it reached */
    const stepped = (pumped) => {
      const test = Object.assign(copy(timbo), { test_type: 'step', recovery_time_min: null, recovery_level_m: null });
      test.steps = pumped.map(([rate, reached], k) => Object.assign(copy(timbo.steps[0]), {
        label: `Step ${k + 1}`, step_number: k + 1, discharge_m3_per_h: rate, time_min: [1, 5, 10, 30, 60],
        water_level_m: [0.8, 0.9, 0.95, 0.99, 1].map((part) => test.static_water_level_m + part * reached) }));
      return test;
    };
    /* a strong borehole: the marks of its specific drawdown are 0.0005 day/m²
     * apart, and rounded to three decimals two of them were one number */
    const strong = stepped([[12, 0.55], [24, 1.25], [36, 2.1]]);
    look('step test, a strong borehole', charts.stepTest(C.analysePumpingTest(strong, cfg.pumping || cfg), still), 15);
    /* a borehole that loses little has its steps on a level line, where their
     * names ran into one another, and the line ran through those of steps that
     * are off it */
    const losing = (steps, loss) => Array.from({ length: steps }, (_, k) => 1 + 0.8 * k).map((q) => [q, 0.9 * q + loss * q * q]);
    [['four steps and little loss', losing(4, 0.02)], ['eight steps and little loss', losing(8, 0.02)],
      ['eight steps', losing(8, 0.3)], ['three steps off the line', [[1, 0.8], [2, 2.2], [3, 3]]],
      ['four steps off the line', [[1, 0.95], [1.8, 1.62], [2.6, 2.75], [3.4, 3.3]]],
      ['three steps close together', [[1, 0.95], [1.2, 1.16], [1.4, 1.38], [5, 6]]]].forEach(([how, pumped]) => {
      look(`step test, ${how}`, charts.stepTest(C.analysePumpingTest(stepped(pumped), cfg.pumping || cfg), still), 15);
    });
    /* more steps than there are colours: the seventh was drawn as the first */
    const many = stepped(Array.from({ length: 14 }, (_, k) => [1 + 0.5 * k, 1 + 0.6 * k]));
    look('overview, more steps than colours', charts.testOverview(many, null, still), 15);
    look('step curves, more steps than colours', charts.stepDrawdown(many, still), 15);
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
    look('survival, none censored', charts.survivalCurves(judged(['India Mark II', 'Afridev'], 0), {}), 15);
    /* more contractors than there are colours: the ninth was drawn as the first */
    look('survival, more groups than colours', charts.survivalCurves(
      judged(Array.from({ length: 18 }, (_, k) => `Contractor ${k + 1}`)), {}), 15);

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
    /* a figure is laid out for the app's own face, and until that has come the
     * page stands in the machine's, which is a sixth wider on some */
    const face = await page.evaluate(async () => {
      await Promise.all([400, 600].map((weight) => document.fonts.load(`${weight} 11px Inter`)));
      return document.fonts.check('11px Inter');
    });
    check(`${where}: the app's own face is there to measure in`, face);
    await page.evaluate(`window.lettering = ${lettering}`);
    const { names, found } = await page.evaluate(faults, print);
    check(`${where}: every figure was drawn (${names.length})`, names.length >= 60, names.join(', '));
    names.concat(Object.keys(found).filter((n) => !names.includes(n))).forEach((name) => {
      check(`${where}: ${name}`, !found[name], (found[name] || []).slice(0, 6).join('\n     '));
    });
  }

  /* a picture for a report carries that face: on a machine without it the
   * picture was set in another, and its words ran over what stands beside them */
  const widths = await page.evaluate(async () => {
    const svg = window.GWT.charts.keyedFrame({ width: 560, height: 200, xLabel: 'Discharge', yLabel: 'Drawdown',
      title: 'Step drawdown analysis (Hantush-Bierschenk), two points', xDomain: [0, 1], yDomain: [0, 1] }).svg;
    svg.setAttribute('width', 560);
    document.body.appendChild(svg);
    const title = Array.from(svg.querySelectorAll('text')).find((t) => t.textContent.startsWith('Step')).getBBox();
    svg.remove();
    const png = await window.GWT.charts.toPng(svg, { scale: 4 }), image = new Image();
    image.src = png.dataUrl;
    await image.decode();
    const canvas = document.createElement('canvas'), brush = canvas.getContext('2d');
    canvas.width = image.width;
    canvas.height = image.height;
    brush.drawImage(image, 0, 0);
    const dots = brush.getImageData(0, Math.floor(title.y * 4), image.width, Math.ceil(title.height * 4)).data;
    const inked = Array.from({ length: dots.length / 4 }, (_, i) => i).filter((i) => dots[4 * i + 1] < 128)
      .map((i) => (i % image.width) / 4);
    return [title.width, inked.reduce((a, b) => Math.max(a, b), 0) - inked.reduce((a, b) => Math.min(a, b), 1e9)];
  });
  check('a picture for a report is set in the face it was laid out for', Math.abs(widths[0] - widths[1]) < 4,
    `the title is ${widths[0].toFixed(0)} px wide on the page and ${widths[1].toFixed(0)} px in the picture`);

  /* the desktop's diagrams of a water, beside the browser's Piper diagram */
  const functions = [lettering, readPiper, readStiff].map((run) => `window.${run.name} = ${run};`).join('\n');
  await page.evaluate(functions);
  await page.evaluate(() => window.GWT.app.loadSample('dr_timbo'));
  await page.waitForFunction(() => !window.GWT.app.recomputeState.running && window.GWT.app.derived.sample);
  const browsers = await page.evaluate((waters) => Object.fromEntries(Object.entries(waters).map(([name, times]) => {
    const water = JSON.parse(JSON.stringify(window.GWT.app.derived.sample));
    water.results.forEach((r) => Object.keys(times).forEach((ion) => {
      if (r.parameter.toLowerCase().includes(ion)) r.value *= times[ion];
    }));
    const svg = document.body.appendChild(window.GWT.charts.piper([water]));
    const [, , width, height] = svg.getAttribute('viewBox').split(' ');
    svg.setAttribute('width', width);
    svg.setAttribute('height', height);
    return [name, Object.assign({ said: window.lettering(svg, true) }, window.readPiper(svg))];
  })), WATERS);
  const shares = await page.evaluate(() => {
    const { app, core: C } = window.GWT, water = JSON.parse(JSON.stringify(app.derived.sample));
    water.results.push(Object.assign({}, water.results[0], { parameter: 'Carbonate', value: 45, unit: 'mg/L' }));
    const { hco3, cl, so4 } = C.buildSpineView({ log: app.derived.log, assessment: C.assessSample(water) }).quality.piper.meq;
    return [hco3 / (hco3 + cl + so4), C.faciesOf(water).anions.HCO3];
  });
  check("the Depth Spine's ions count carbonate with bicarbonate, as the figures do",
    Math.abs(shares[0] - shares[1]) < 1e-3, shares.join(' and '));
  await page.setViewportSize({ width: 390, height: 900 });
  for (const [name, { html, ions }] of Object.entries(spinePages(WATERS))) {
    await page.setContent(html, { waitUntil: 'load' });
    await page.locator('button', { hasText: 'Water quality' }).first().click();
    await page.waitForSelector('svg.plot');
    await page.evaluate(functions);
    const [piper, stiff] = await page.evaluate(() => Array.from(document.querySelectorAll('svg.plot')).map((svg, i) => {
      const [, , width, height] = svg.getAttribute('viewBox').split(' '), shown = svg.getBoundingClientRect().width;
      /* a copy in the units of the drawing, where the page has room for it */
      const copy = document.body.appendChild(svg.cloneNode(true));
      copy.removeAttribute('class');
      copy.setAttribute('width', width);
      copy.setAttribute('height', height);
      const said = window.lettering(copy, i === 0);
      const least = Math.min(...Array.from(copy.querySelectorAll('text')).map((t) => parseFloat(getComputedStyle(t).fontSize)));
      if (least * shown / width < 9) said.push(`letters of ${(least * shown / width).toFixed(1)} px on a phone`);
      return { said, reads: i === 0 ? window.readPiper(copy) : window.readStiff(copy) };
    }));
    const browser = browsers[name], apart = (one, two) => Math.max(...one.map((at, i) => (
      two[i] ? Math.hypot(at[0] - two[i][0], at[1] - two[i][1]) : Infinity)));
    check(`Piper, ${name}`, !browser.said.length, browser.said.slice(0, 6).join('\n     '));
    ['names', 'types', 'numbers'].filter((what) => piper.reads[what] !== browser[what]).forEach((what) => {
      piper.said.push(`${what}: "${piper.reads[what]}", and "${browser[what]}" in the browser`);
    });
    if (!(apart(browser.places, piper.reads.places) < 0.08)) piper.said.push('a number stands elsewhere than in the browser');
    if (!(apart(browser.marks, piper.reads.marks) < 0.01)) piper.said.push('the water stands elsewhere than in the browser');
    check(`on the desktop's Depth Spine: Piper, ${name}`, !piper.said.length, piper.said.slice(0, 6).join('\n     '));
    const { drawn, most, inside } = stiff.reads;
    if (!inside) stiff.said.push(`runs out of its frame, which ends at ${most} meq/L`);
    if (!ions.every((meq, i) => Math.abs(meq - drawn[i]) < most / 100)) stiff.said.push(`reads ${drawn} for ${ions} meq/L`);
    check(`on the desktop's Depth Spine: Stiff, ${name}`, !stiff.said.length, stiff.said.slice(0, 6).join('\n     '));
  }
  /* on the pages themselves, from a phone to a wide screen: two figures side by
   * side had numbers 6 px high on a small laptop, and one with the row to
   * itself had them 18 px high */
  const shown = [];
  await page.goto(base + '/index.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.GWT && window.GWT.app);
  for (const [sample, keys] of [['rokel', ['ves']], ['kuntolo', ['pumping']], ['dr_timbo', ['pumping', 'quality', 'costing']]]) {
    await page.evaluate(async (which) => {
      await window.GWT.app.loadSample(which);
      await window.GWT.app.recompute();
      await window.GWT.app.inversionsSettled();
    }, sample);
    for (const key of keys) {
      for (const width of [390, 820, 1024, 1280, 1600]) {
        await page.setViewportSize({ width, height: 900 });
        shown.push(...await page.evaluate(async ([name, wide]) => {
          const app = window.GWT.app;
          app.store.set('nav', name);
          app.render();
          await new Promise((done) => { requestAnimationFrame(() => requestAnimationFrame(done)); });
          return Array.from(document.querySelectorAll('#page-host .figure > svg:not(.sheet-paper)')).map((svg) => {
            const high = Array.from(svg.querySelectorAll('text')).filter((t) => t.textContent.trim() && t.getClientRects().length)
              .map((t) => {
                const { a, b } = t.getScreenCTM();
                return Number(t.getAttribute('font-size') || 11) * Math.hypot(a, b);
              });
            const said = svg.closest('.figure').querySelector('figcaption').textContent;
            return { where: `${name} at ${wide} px, ${said.slice(0, 45)}`, least: Math.min(...high), most: Math.max(...high) };
          });
        }, [key, width]));
      }
    }
  }
  const unread = shown.filter((one) => one.least < 8 || one.most > 19);
  check(`the lettering of ${shown.length} figures on the pages is 8 to 19 px high, from a phone to a wide screen`,
    shown.length > 50 && !unread.length,
    unread.map((one) => `${one.where}: ${one.least.toFixed(1)} to ${one.most.toFixed(1)} px`).join('\n     '));
  check('no console errors', consoleErrors.length === 0, consoleErrors.slice(0, 5).join('\n'));
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} figure checks passed`);
process.exit(failed.length ? 1 : 0);
