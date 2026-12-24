/* The pumping test co-pilot (PLAN.md step 2.1), played back at speed.
 *
 * The co-pilot reads the time from one place, GWT.pumpCopilotClock when a
 * test sets it, so these checks drive that clock rather than wait: the Dr
 * Timbo test is pumped for its 30 minutes and recovered for an hour in a
 * few seconds, and the Kuntolo step test for its three hours. What is
 * checked is what PLAN.md asks for:
 *
 *   - Dr Timbo's readings raise "do not stop" (and "still inside casing
 *     storage") at 30 minutes;
 *   - the Kuntolo sheet, with no discharges, cannot be written until every
 *     step carries one or an explicit "not measured" and a reason;
 *   - each warning: the pump intake, a drifting discharge, casing storage;
 *   - the schedule, its sound, and its restart when the pump stops;
 *   - a reload, and a phone that slept, come back to the right minute from
 *     the device clock, with nothing lost;
 *   - the live Cooper-Jacob estimate runs in the engine worker and says
 *     when it is steady;
 *   - the live charts can be read on this phone: the letters, the numbers of
 *     both axes, and a key that covers no reading and names what is drawn;
 *   - the workbook written is read back by this app's own reader, and is
 *     the same, cell for cell, as the copies committed in fixtures/, which
 *     tests/test_pumping_copilot.py reads with the Python reader.
 *
 * The drilling log co-pilot (PLAN.md step 2.3) is played back after it, on
 * GWT.drillCopilotClock: drillingPlayback below says what it checks.
 *
 *     node tests/webapp/copilot.mjs                    # check
 *     node tests/webapp/copilot.mjs --write-fixtures   # rewrite fixtures/
 */
import { chromium } from 'playwright';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { serveDocs } from './harness.mjs';

const WRITE = process.argv.includes('--write-fixtures');
const FIXTURES = new URL('./fixtures/', import.meta.url);

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : '\n     ' + detail}`);
}

/* 08:00 on 3 October 2026 in Freetown, which keeps UTC all year, so the
 * clock times in the fixtures are the same on any machine. */
const START = Date.UTC(2026, 9, 3, 8, 0, 0);
const MIN = 60000;

/* Dr Timbo, as transcribed in examples/data/dr_timbo: a 30-minute constant
 * test at 2.93 m3/h and an hour of recovery. */
const TIMBO_PUMPING = [[1, 13.1], [2, 15.5], [3, 17.41], [4, 18.37], [5, 19.34],
  [10, 27.34], [15, 30.76], [20, 33.34], [25, 37.77], [30, 42.26]];
const TIMBO_RECOVERY = [[1, 42.2], [2, 41.78], [3, 41.39], [4, 41.14], [5, 39.67],
  [10, 38.38], [15, 37.26], [20, 35.26], [25, 35.18], [30, 34.58], [35, 33.85],
  [40, 33.18], [45, 32.55], [50, 31.95], [55, 31.05], [60, 30.38]];

/* Kuntolo, as transcribed in examples/data/kuntolo: three hourly steps on
 * the test's own clock, no discharges, levels below the 60 m intake. */
const KUNTOLO_STEPS = [
  [[1, 10.8], [2, 11.89], [3, 12.3], [4, 12.64], [5, 12.97], [6, 13.23], [7, 13.44],
    [8, 13.6], [9, 13.7], [10, 13.8], [12, 13.91], [14, 14.06], [16, 14.14],
    [18, 14.2], [20, 14.27], [22, 14.34], [24, 14.37], [26, 14.4], [28, 14.44],
    [30, 14.48], [32, 14.51], [34, 14.55], [36, 14.57], [38, 14.61], [40, 14.66],
    [42, 14.68], [44, 14.71], [46, 14.74], [48, 14.78], [50, 14.82], [52, 14.84],
    [55, 14.86], [57, 14.89], [60, 14.96]],
  [[61, 14.98], [62, 14.99], [63, 15.31], [64, 15.54], [65, 15.65], [66, 16.1],
    [67, 16.23], [68, 16.34], [69, 16.42], [70, 16.48], [72, 16.6], [74, 16.68],
    [76, 16.73], [78, 16.8], [80, 16.88], [82, 16.96], [84, 17.03], [86, 17.1],
    [88, 17.23], [90, 17.4], [92, 17.76], [94, 18.04], [96, 18.59], [98, 20.25],
    [100, 21.3], [102, 21.82], [104, 23.1], [106, 28.63], [108, 34.76], [110, 40.41],
    [112, 41.1], [115, 46.65], [117, 48.3], [120, 52.72]],
  [[121, 55.12], [122, 56.88], [123, 57.89], [124, 58.84], [125, 60.02],
    [126, 61.03], [127, 64.25], [128, 66.35], [129, 68.56], [130, 70.26]],
];
const KUNTOLO_RECOVERY = [[1, 67.56], [2, 63.26], [3, 60], [5, 59.5], [10, 57.83],
  [20, 53.94], [30, 50.06], [40, 46.28], [60, 39.49]];

const { server, base } = await serveDocs();
const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
const context = await browser.newContext({
  viewport: { width: 412, height: 915 }, timezoneId: 'Africa/Freetown',
  permissions: ['geolocation'],
  geolocation: { latitude: 8.4657, longitude: -13.2317, accuracy: 6 },
});
const page = await context.newPage();
const consoleErrors = [];
page.on('console', (m) => { if (m.type() === 'error') consoleErrors.push(m.text()); });
page.on('pageerror', (e) => consoleErrors.push('pageerror: ' + e.message));

/* Put the co-pilot's clock under the test's hand, once the page has loaded
 * it. The time is kept in sessionStorage so that it survives a reload, as
 * the device clock does. */
async function wire() {
  await page.waitForFunction(() => window.GWT && window.GWT.app && window.GWT.pumpCopilot,
    null, { timeout: 30000 });
  await page.evaluate(() => {
    window.__t = Number(sessionStorage.getItem('__t'));
    window.GWT.pumpCopilotClock = () => window.__t;
    /* the workbook downloads land here instead of on disk */
    window.__downloads = [];
    const real = window.GWT.support.download;
    window.GWT.support.download = async (name, data) => {
      const bytes = new Uint8Array(await new Response(data).arrayBuffer());
      window.__downloads.push({ name, bytes: Array.from(bytes) });
      void real;
    };
  });
}

/* Move the device clock to `ms` and let the co-pilot see it. */
async function at(ms) {
  await page.evaluate((t) => {
    window.__t = t;
    sessionStorage.setItem('__t', String(t));
    window.GWT.pumpCopilot.tick();
  }, ms);
}

async function redraw() {
  await page.evaluate(() => window.GWT.app.render());
  await page.waitForTimeout(30);
}

async function warnings() {
  return page.evaluate(() => Array.from(document.querySelectorAll('[data-warning]'))
    .map((n) => [n.getAttribute('data-warning'), n.textContent]));
}

function codes(list) { return list.map((w) => w[0]); }

/* The live chart of a co-pilot as this phone shows it: the words of its key,
 * and what stops the crew from reading it. */
async function liveChart(title) {
  return page.evaluate((start) => {
    const svg = Array.from(document.querySelectorAll('#page-host svg'))
      .find((s) => (s.getAttribute('aria-label') || '').startsWith(start));
    const plot = svg && svg.querySelector('[data-plot]'), key = svg && svg.querySelector('[data-key]');
    if (!plot || !key) return { key: [], faults: ['no chart with a key of its own'] };
    const faults = [], shown = svg.getBoundingClientRect().width / svg.viewBox.baseVal.width;
    svg.querySelectorAll('text').forEach((t) => {
      const px = Number(t.getAttribute('font-size')) * shown;
      if (px < 8) faults.push(`"${t.textContent}" is ${px.toFixed(1)} px high`);
    });
    const [, top, , high] = plot.getAttribute('data-plot').split(' ').map(Number);
    if (key.getBBox().y < top + high) faults.push('the key is on the plot');
    ['x', 'y'].forEach((axis) => {
      const numbers = Array.from(svg.querySelectorAll(`[data-tick^="${axis} "]`)).map((t) => t.textContent);
      if (new Set(numbers).size < 2) faults.push(`numbers on the ${axis} axis: ${numbers}`);
    });
    const ink = (node) => [node.getAttribute('fill'), node.getAttribute('stroke')].find((c) => c && c !== 'none');
    const drawn = Array.from(plot.querySelectorAll('path,line,rect,circle')).map(ink);
    key.querySelectorAll('path,line,rect,circle').forEach((mark) => {
      if (!drawn.includes(ink(mark))) faults.push('the key shows a mark that is not on the plot: ' + mark.outerHTML);
    });
    return { key: Array.from(key.querySelectorAll('text')).map((t) => t.textContent), faults };
  }, title);
}

async function setUp(values) {
  await page.evaluate((v) => {
    Object.keys(v).forEach((k) => window.GWT.pumpCopilot.setSetup(k, v[k]));
  }, values);
}

async function click(selector) {
  await page.click(selector);
  await page.waitForTimeout(40);
}

/* The workbook's first sheet as this app's reader sees it, and what the
 * engine's pumping reader makes of it. */
async function readBack(bytes) {
  return page.evaluate(async (b) => {
    const S = window.GWT.support, C = window.GWT.core;
    const sheets = await S.readXlsx(new Uint8Array(b).buffer);
    const test = C.pumpingFromGrid(sheets[0].rows, 'copilot.xlsx');
    return {
      sheets: sheets.map((s) => ({ name: s.name, rows: s.rows })),
      test: {
        type: test.test_type, swl: test.static_water_level_m, pump: test.pump_setting_m,
        depth: test.borehole_depth_m, ref: test.borehole_ref,
        easting: test.site.easting, northing: test.site.northing, zone: test.site.utm_zone,
        steps: test.steps.map((s) => ({ t: Array.from(s.time_min),
          wl: Array.from(s.water_level_m), q: s.discharge_m3_per_h })),
        recoveryT: test.recovery_time_min ? Array.from(test.recovery_time_min) : null,
        recoveryWl: test.recovery_level_m ? Array.from(test.recovery_level_m) : null,
        flags: test.flags.map((f) => f.code),
      },
    };
  }, Array.from(bytes));
}

/* The release in the "Written by" cell moves with every release, and is
 * not what the fixture holds the co-pilot to. */
function comparable(sheets) {
  return JSON.stringify(sheets.map((s) => ({ name: s.name, rows: s.rows.map((row) =>
    row.map((c) => (typeof c === 'string' ? c.replace(/co-pilot \d+\.\d+\.\d+\S*/, 'co-pilot X') : c))) })));
}

async function fixture(name, bytes) {
  const file = new URL(name, FIXTURES);
  if (WRITE) {
    await mkdir(FIXTURES, { recursive: true });
    await writeFile(file, Buffer.from(bytes));
    console.log('wrote ' + fileURLToPath(file));
    return true;
  }
  let committed;
  try { committed = await readFile(file); } catch { return false; }
  const ours = await readBack(bytes);
  const theirs = await readBack(committed);
  return comparable(ours.sheets) === comparable(theirs.sheets);
}

async function lastDownload(count) {
  await page.waitForFunction((n) => window.__downloads.length >= n, count);
  return page.evaluate(() => {
    const d = window.__downloads[window.__downloads.length - 1];
    return d ? { name: d.name, bytes: d.bytes } : null;
  });
}

/* The drilling log co-pilot (PLAN.md step 2.3), on its own clock: a
 * formation can only be one of the lithology classes; the rate comes from
 * the clock; a water strike carries the engine's airlift yield; a cuttings
 * photograph keeps its provenance and its depths; a day is countersigned,
 * and a later change shows; and the log is read back by this app's own
 * reader. tests/test_drilling_copilot.py reads the same sheets in Python. */
const DRILL = Date.UTC(2026, 9, 10, 7, 0, 0);

async function drillClock(ms) {
  await page.evaluate((t) => {
    window.__t = t;
    sessionStorage.setItem('__t', String(t));
  }, ms);
}

async function wireDrill() {
  await page.waitForFunction(() => window.GWT && window.GWT.app && window.GWT.drillCopilot,
    null, { timeout: 30000 });
  await page.evaluate(() => {
    window.__t = Number(sessionStorage.getItem('__t'));
    window.GWT.drillCopilotClock = () => window.__t;
  });
}

async function drillingPlayback() {
  await drillClock(DRILL);
  await page.evaluate(() => window.GWT.app.goto('drillcopilot'));
  await wireDrill();
  await page.evaluate(() => {
    window.GWT.drillCopilot.discard();
    window.GWT.app.store.set('photoPosition', false);
    window.GWT.app.render();
  });
  await page.waitForSelector('[data-dc="start"]');
  const opened = await page.evaluate(() => ({
    head: document.querySelector('#page-host h1')?.textContent,
    said: document.querySelector('#page-host .callout-info')?.textContent,
    nav: !!Array.from(document.querySelectorAll('#app-nav .nav-item'))
      .find((n) => n.textContent.includes('Drilling co-pilot')),
    hash: location.hash,
  }));
  check('drilling: the page opens at #/drillcopilot, with a nav entry',
    opened.head === 'Drilling log co-pilot' && opened.nav && opened.hash === '#/drillcopilot',
    JSON.stringify(opened));
  check('drilling: the page says it is in the browser app only, in the catalogue\'s words',
    opened.said === await page.evaluate(() => window.GWT.core.phrase('drilling_copilot.browser_only')),
    opened.said);

  await page.evaluate(() => {
    const D = window.GWT.drillCopilot;
    [['community', "Dr. Timbo's Residence"], ['boreholeRef', 'BH-1'], ['method', 'DTH hammer'],
      ['driller', 'A. Sesay'], ['bitIn', 6.5]].forEach(([k, v]) => D.setSetup(k, v));
  });
  await click('[data-dc="start"]');
  await page.waitForSelector('select[data-dc="lithology"]');

  /* 1. the formation is a list of the classes, and nothing typed in */
  const control = await page.evaluate(() => {
    const select = document.querySelector('select[data-dc="lithology"]');
    const C = window.GWT.core;
    return {
      options: Array.from(select.options).filter((o) => o.value).map((o) => o.textContent).sort(),
      classes: C.LITHOLOGY_CLASSES.concat([C.LITHOLOGY_OTHER]).map((c) => c.label).sort(),
      typed: !!document.querySelector('input[data-dc="lithology"], textarea[data-dc="lithology"]'),
    };
  });
  check('drilling: the formation is chosen from the lithology classes, with no box to type one',
    JSON.stringify(control.options) === JSON.stringify(control.classes) && !control.typed,
    JSON.stringify(control));
  const refused = await page.evaluate(() => {
    const D = window.GWT.drillCopilot;
    const out = {};
    for (const [name, form] of [['words', { bottom_m: 5, lithology: 'Reddish brown clay' }],
      ['slip', { bottom_m: 5, lithology: 'clay', note: 'soft saprolite' }]]) {
      try { D.endInterval(form); out[name] = 'logged'; } catch (e) { out[name] = e.message; }
    }
    out.count = D.session().intervals.length;
    return out;
  });
  check('drilling: a formation typed in as words is not logged',
    refused.words === 'Choose the formation from the list.', JSON.stringify(refused));
  check('drilling: saprolite cannot be logged as clay by a note that names it',
    /would read as Saprolite, not Clay/.test(refused.slip) && refused.count === 0,
    JSON.stringify(refused));

  /* 2. the rate from the clock: 12 minutes for 5 m through the form, then
   * 15 minutes for the next 5 m */
  await drillClock(DRILL + 12 * MIN);
  await page.fill('input[data-dc="bottom"]', '5');
  await page.dispatchEvent('input[data-dc="bottom"]', 'change');
  await page.selectOption('select[data-dc="lithology"]', 'topsoil');
  await page.fill('input[data-dc="note"]', 'reddish brown, lateritic');
  await page.dispatchEvent('input[data-dc="note"]', 'change');
  await click('[data-dc="log"]');
  await drillClock(DRILL + 27 * MIN);
  const logged = await page.evaluate(() => {
    const D = window.GWT.drillCopilot;
    D.endInterval({ bottom_m: 10, lithology: 'saprolite', note: 'clayey' }, { stop: true });
    D.draw();
    const s = D.session();
    return { rates: s.intervals.map((iv) => D.penetrationMinPerM(iv)),
      descriptions: s.intervals.map((iv) => D.description(iv.lithology, iv.note)),
      shown: document.querySelector('[data-interval="0"]')?.textContent || '' };
  });
  check('drilling: the penetration rate is the clock\'s, 2.4 and 3.0 min/m',
    JSON.stringify(logged.rates) === '[2.4,3]' && logged.shown.includes('2.40 min/m'),
    JSON.stringify(logged));

  /* 3. a water strike with its airlift yield */
  const strike = await page.evaluate(() => {
    const D = window.GWT.drillCopilot, C = window.GWT.core;
    const reading = { depth_m: 8, method: 'bucket', volume_l: 20, timings_s: [25, 24.6, 25.4] };
    const st = D.setStrike(1, reading);
    let vnotch = null;
    try { D.setStrike(0, { depth_m: 4, method: 'vnotch', head_mm: 34 }); vnotch = D.session().intervals[0].strike; }
    catch (e) { vnotch = e.message; }
    D.draw();
    return { st, engine: C.airliftYield('bucket', { volume_l: 20, timings_s: [25, 24.6, 25.4] }),
      vnotch, text: document.querySelector('[data-interval="1"] [data-dc="strike"]')?.textContent || '' };
  });
  check('drilling: a water strike carries the engine\'s airlift yield, 0.8 L/s from a timed container',
    Math.abs(strike.st.q_l_per_s - 0.8) < 1e-12 && strike.st.basis === strike.engine.basis &&
    strike.text.includes('0.80 L/s by airlift'), JSON.stringify(strike));
  check('drilling: a V-notch head below its range gives a yield and says so',
    strike.vnotch && strike.vnotch.flags.map((f) => f.code).join() === 'vnotch_head_outside',
    JSON.stringify(strike.vnotch));

  /* 4. a cuttings photograph, attached in the slot, with its provenance and depths */
  const photoRef = JSON.parse(await readFile(new URL('reference.json', import.meta.url), 'utf8'))
    .photo_evidence.cases.fixture.record;
  const jpeg = await readFile(new URL('fixtures/photo_exif.jpg', import.meta.url));
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'),
    page.click('.img-slot[data-key="cuttings-1"] .img-slot-drop')]);
  await chooser.setFiles({ name: 'cuttings.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await page.waitForFunction(() => !!window.GWT.drillCopilot.session().intervals[1].photo,
    null, { timeout: 15000 });
  const photo = await page.evaluate(() => window.GWT.drillCopilot.session().intervals[1].photo);
  const sorted = (x) => JSON.stringify(Object.fromEntries(Object.keys(x).sort()
    .filter((k) => k !== 'attached_at').map((k) => [k, x[k]])));
  check('drilling: a cuttings photograph keeps the provenance record Python makes of it',
    sorted(photo.provenance) === sorted(photoRef), `js ${sorted(photo.provenance)}\n     py ${sorted(photoRef)}`);
  check('drilling: and the depths of the interval it is of',
    JSON.stringify(photo.depth) === '{"top_m":5,"bottom_m":10}', JSON.stringify(photo.depth));

  /* 5. the day countersigned, and a change after it shown */
  await page.evaluate(() => window.GWT.drillCopilot.draw());
  await page.fill('input[data-sign="2026-10-10"]', 'M. Kamara');
  await page.dispatchEvent('input[data-sign="2026-10-10"]', 'change');
  await drillClock(DRILL + 9 * 60 * MIN);
  await click('[data-sign-button="2026-10-10"]');
  const signed = await page.evaluate(() => {
    const D = window.GWT.drillCopilot;
    const s = D.session();
    const out = { status: document.querySelector('[data-day="2026-10-10"]')?.getAttribute('data-status'),
      sig: s.signatures['2026-10-10'] };
    try { D.correctInterval(0, { note: 'reddish brown' }); out.unreasoned = 'changed'; }
    catch (e) { out.unreasoned = e.message; }
    D.correctInterval(0, { note: 'reddish brown' }, 'lateritic was the next interval');
    D.draw();
    out.after = document.querySelector('[data-day="2026-10-10"]')?.getAttribute('data-status');
    out.amendments = D.session().amendments;
    return out;
  });
  check('drilling: the supervisor countersigns the day, with the name and the device time',
    signed.status === 'signed' && signed.sig.length === 1 && signed.sig[0].name === 'M. Kamara' &&
    signed.sig[0].at === DRILL + 9 * 60 * MIN && signed.sig[0].metres === 10, JSON.stringify(signed));
  check('drilling: a change after the countersign needs a reason and leaves the day amended',
    /Give the reason/.test(signed.unreasoned) && signed.after === 'amended' &&
    signed.amendments.length === 1 && signed.amendments[0].reason === 'lateritic was the next interval',
    JSON.stringify(signed));

  /* 6. kept across a reload, mid-interval, on the device clock */
  await page.evaluate(() => window.GWT.drillCopilot.startInterval());
  await drillClock(DRILL + 9 * 60 * MIN + 5 * MIN);
  await page.evaluate(() => window.GWT.app.store.flush());
  await page.reload({ waitUntil: 'load' });
  await wireDrill();
  const kept = await page.evaluate(() => {
    const s = window.GWT.drillCopilot.session();
    return { n: s.intervals.length, current: s.current,
      shown: document.querySelector('[data-dc="drilling"]')?.textContent || '' };
  });
  check('drilling: a reload comes back to the log and the interval being drilled',
    kept.n === 2 && kept.current && kept.current.top_m === 10 &&
    kept.current.started_at === DRILL + 9 * 60 * MIN, JSON.stringify(kept));
  await page.evaluate(() => window.GWT.drillCopilot.cancelCurrent());

  /* 7. the drilling log, read back by this app's own reader */
  const back = await page.evaluate(async () => {
    const D = window.GWT.drillCopilot, S = window.GWT.support, C = window.GWT.core;
    const bytes = await D.drillingWorkbook(D.session());
    const sheets = await S.readXlsx(new Uint8Array(bytes).buffer);
    const log = C.drillingFromGrid(sheets[0].rows, 'copilot.xlsx');
    const daily = await S.readXlsx(new Uint8Array(await D.dailyWorkbook(D.session())).buffer);
    return {
      names: sheets.map((s) => s.name), daily: daily.map((s) => s.name),
      intervals: log.intervals.map((iv) => [iv.top_m, iv.bottom_m, C.lithologyClass(iv.description).key,
        iv.from_time, iv.to_time, iv.penetration_rate_m_per_min, iv.bit_diameter_in]),
      strikes: log.water_strikes_m, ref: log.borehole_ref, depth: log.total_depth_m,
      flags: log.flags.map((f) => f.code),
      photoRow: sheets[1].rows[1],
      sha: D.session().intervals[1].photo.provenance.sha256,
    };
  });
  check('drilling: the log is read back by the engine\'s reader as it was logged',
    JSON.stringify(back.intervals) === JSON.stringify([
      [0, 5, 'topsoil', '07:00', '07:12', 1 / 2.4, 6.5],
      [5, 10, 'saprolite', '07:12', '07:27', 1 / 3, 6.5]]) &&
    JSON.stringify(back.strikes) === '[4,8]' && back.ref === 'BH-1' && back.depth === 10 &&
    back.flags.length === 0, JSON.stringify(back));
  check('drilling: the workbook lists the cuttings photograph by its depths and hash, and a daily sheet a day',
    JSON.stringify(back.names) === '["Drilling Log","Cuttings photos","Countersigns"]' &&
    back.photoRow[0] === 5 && back.photoRow[1] === 10 && back.photoRow[3] === back.sha &&
    JSON.stringify(back.daily) === '["Daily 2026-10-10"]', JSON.stringify(back));
  const used = await page.evaluate(async () => {
    /* another hole is in hand, with a depth typed for it, screens placed and
     * a signature on them: none of it is the new hole's */
    const app = window.GWT.app;
    await app.loadSample('dr_timbo');
    app.store.set('design.totalDepth', 68);
    app.commitSpineScreens([{ top: 27, base: 33 }, { top: 48, base: 53 }]);
    app.spineDecide('design', { stage: 'design', status: 'accepted', value: '0.39 m3/h',
      recommended: '0.39 m3/h', signatory: 'A. Bangura', at: '2026-01-15 09:30', clean: true });
    const last = { depth: app.derived.design.total_depth_m, screens: app.derived.design.screens.length };
    await window.GWT.drillCopilot.useInProject();
    const derived = app.derived;
    return { source: (app.store.get('sources') || {}).drilling?.name, last,
      nav: app.store.get('nav'), depth: derived && derived.log ? derived.log.total_depth_m : null,
      design: derived.design && derived.design.total_depth_m,
      set: JSON.stringify([app.store.get('design'), app.store.get('spine.ledger')]) };
  });
  check('drilling: "use it as this project\'s drilling log" hands the sheet to the design',
    used.source === 'bh_1_drilling_log.xlsx' && used.nav === 'design' && used.depth === 10,
    JSON.stringify(used));
  check('drilling: and the last hole\'s depth, screens and signature stay with the last hole',
    used.last.depth === 68 && used.last.screens === 2 && used.design === 10 &&
    used.set === '[{"screens":null,"totalDepth":null,"pumpIntake":null},{}]', JSON.stringify(used));
  await page.evaluate(() => window.GWT.drillCopilot.discard());
}

try {
  await page.goto(base + '/index.html', { waitUntil: 'load' });
  await page.evaluate((t) => sessionStorage.setItem('__t', String(t)), START);
  await page.goto(base + '/index.html#/pumpcopilot', { waitUntil: 'load' });
  await wire();
  await at(START);

  /* ------------------------------------------------------------ setup */
  const empty = await page.evaluate(() => ({
    head: document.querySelector('#page-host h1')?.textContent,
    browserOnly: document.querySelector('#page-host p.muted')?.textContent,
    nav: !!Array.from(document.querySelectorAll('#app-nav .nav-item'))
      .find((n) => n.textContent.includes('Pumping co-pilot')),
    hash: location.hash,
  }));
  check('setup: the page opens at #/pumpcopilot, with a nav entry',
    empty.head === 'Pumping test co-pilot' && empty.nav && empty.hash === '#/pumpcopilot',
    JSON.stringify(empty));
  check('setup: the page says it exists in the browser app only, in the catalogue\'s words',
    /runs in the browser app only/.test(empty.browserOnly || ''), empty.browserOnly);

  await setUp({ community: "Dr. Timbo's Residence", client: 'Dr. Timbo', boreholeRef: 'BH-1',
    operator: 'WiNGiN', district: 'Western Area Rural', casingIn: 5, riserIn: 1.25,
    depthM: 70, pumpSettingM: 67, plannedRate: 2.93, plannedMin: 30 });
  await redraw();
  // one field through the form itself, as the crew types it
  await page.fill('input[data-setup="staticM"]', '9.44');
  await page.dispatchEvent('input[data-setup="staticM"]', 'change');
  await page.waitForTimeout(50);
  const plan = await page.evaluate(() => ({
    swl: window.GWT.pumpCopilot.session().setup.staticM,
    text: document.querySelector('[data-cp="plan"]')?.textContent || '',
    short: document.querySelector('[data-cp="plan-short"]')?.textContent || '',
  }));
  /* 5 inch casing, 1.25 inch riser, 1 m2/day through Logan's 1.22:
   * 693 x (0.127^2 - 0.03175^2) x 1.22 x 24 = 306.8 min, past 240; 13:06:48
   * is not stopped before 13:07 */
  check('before pumping: the form writes the session', plan.swl === 9.44, String(plan.swl));
  check('before pumping: Schafer\'s period for the cautious range sets "do not stop before 13:07"',
    plan.text.includes('do not stop before 13:07') && plan.text.includes('casing-storage'),
    plan.text);
  check('before pumping: a 30-minute plan is called too short', /shorter than that/.test(plan.short),
    plan.short);

  await click('button:has-text("Record GPS position")');
  await page.waitForFunction(() => !!window.GWT.pumpCopilot.session().gps, null, { timeout: 10000 });
  check('GPS: the position is taken with permission, from a button', true);

  /* ------------------------------------------------------- pumping */
  await click('button:has-text("Start the pump")');
  let live = await page.evaluate(() => ({
    phase: window.GWT.pumpCopilot.session().phase,
    countdown: document.querySelector('[data-cp="countdown"]')?.textContent,
  }));
  check('start: the pump starts on the device clock, first reading due in 30 s',
    live.phase === 'pumping' && live.countdown === '0:30', JSON.stringify(live));

  const beeps0 = await page.evaluate(() => window.GWT.pumpCopilot.beeps());
  await at(START + 0.5 * MIN);
  const due = await page.evaluate(() => ({
    beeps: window.GWT.pumpCopilot.beeps(),
    countdown: document.querySelector('[data-cp="countdown"]')?.textContent,
  }));
  check('schedule: the 0.5-minute reading falls due with a sound',
    due.beeps === beeps0 + 1 && /0.5-minute/.test(due.countdown), JSON.stringify(due));

  const slots = await page.evaluate(() => {
    const P = window.GWT.pumpCopilot;
    const out = [];
    for (let s = 0; out.length < 25; s = P.nextSlot(s)) if (s) out.push(s);
    return out;
  });
  check('schedule: 0.5 to 120 minutes log-spaced, then every 30',
    JSON.stringify(slots) === JSON.stringify([0.5, 1, 1.5, 2, 3, 4, 5, 6, 8, 10, 12, 15,
      20, 25, 30, 40, 50, 60, 75, 90, 120, 150, 180, 210, 240]), JSON.stringify(slots));

  // the first Dr Timbo reading through the form, 3 s after the beep
  await at(START + 1 * MIN + 3000);
  await page.fill('input[data-cp="level"]', '13.1');
  await page.dispatchEvent('input[data-cp="level"]', 'change');
  await click('button[data-cp="record"]');
  const first = await page.evaluate(() => window.GWT.pumpCopilot.session().readings[0]);
  check('reading: taken 3 s after the 1-minute beep, written at minute 1',
    first && first.min === 1 && first.level === 13.1 && first.scheduled, JSON.stringify(first));
  /* At minute 1 the drawdown says 13 minutes of casing storage, a floor that
   * grows to 117 by minute 30: it must not pull the advice before the
   * cautious 13:07 the crew was given before the pump started. */
  const minute1 = (await warnings()).find((w) => w[0] === 'do_not_stop');
  check('advice: the first reading does not bring "do not stop before" forward',
    !!minute1 && /^Warning: Do not stop before 13:07/.test(minute1[1]), JSON.stringify(minute1));

  // the bucket: 20 litres, three timings, averaged into the rate
  await page.fill('input[data-cp="bucket-timings"]', '24.5, 24.6, 24.7');
  await page.dispatchEvent('input[data-cp="bucket-timings"]', 'change');
  await page.waitForTimeout(50);
  await click('button[data-cp="record-bucket"]');
  const q = await page.evaluate(() => window.GWT.pumpCopilot.session().steps[0].discharges[0]);
  check('discharge: 20 L in 24.5, 24.6 and 24.7 s is 2.93 m3/h',
    q && Math.abs(q.rate - 20 / 24.6 * 3.6) < 1e-3 && q.method === 'bucket' &&
    q.timingsS.length === 3, JSON.stringify(q));

  for (const [m, level] of TIMBO_PUMPING.slice(1)) {
    await at(START + m * MIN + 2000);
    await page.evaluate((l) => window.GWT.pumpCopilot.record(l), level);
  }
  await redraw();
  const at30 = await warnings();
  const doNotStop = at30.find((w) => w[0] === 'do_not_stop');
  check('Dr Timbo at 30 minutes: "do not stop"', !!doNotStop && /^Warning: Do not stop before 13:07/.test(doNotStop[1]),
    JSON.stringify(at30));
  const storage = at30.find((w) => w[0] === 'casing_storage');
  /* 2.93 m3/h over 32.82 m: 0.0892 m3/h per m, at least 117.5 minutes of
   * storage, and the cautious 306.8 until the readings pass that */
  check('Dr Timbo at 30 minutes: still inside casing storage, at least until 09:58',
    !!storage && storage[1].includes('until about 13:07') &&
    storage[1].includes('at least 1 h 58 min, ending about 09:58'), JSON.stringify(storage));
  check('Dr Timbo at 30 minutes: no intake or drift warning',
    !codes(at30).includes('level_at_intake') && !codes(at30).includes('discharge_drift'),
    JSON.stringify(codes(at30)));
  const readings = await page.evaluate(() => window.GWT.pumpCopilot.session().readings
    .map((r) => [r.min, r.scheduled]));
  check('reading: every Dr Timbo minute is a scheduled one',
    readings.length === 10 && readings.every((r) => r[1]), JSON.stringify(readings));
  await page.waitForFunction(() => document.querySelector('[data-cp="estimate"]')
    ?.getAttribute('data-state'));
  const est30 = await page.evaluate(() => document.querySelector('[data-cp="estimate"]')
    .getAttribute('data-state'));
  check('Dr Timbo at 30 minutes: no Cooper-Jacob estimate inside casing storage',
    est30 === 'storage', est30);
  const chart = await page.evaluate(() => document.querySelectorAll('#page-host svg circle').length);
  check('plot: drawdown against log time, one mark a reading', chart >= 10, String(chart));
  /* the key lay over the 1-minute reading, and its letters were 5 px high */
  const pumped = await liveChart('Drawdown as read');
  check('plot: the phone shows it in letters that can be read, with its key off the readings',
    !pumped.faults.length && String(pumped.key) === 'Pumping,Pump intake,Casing storage', JSON.stringify(pumped));

  const early = await page.evaluate(() => window.GWT.pumpCopilot.save()
    .then(() => '', (e) => e.message));
  check('workbook: not written while the pump is still running',
    /has not been stopped yet/.test(early), early);

  // stopping early asks first
  await click('button[data-cp="stop"]');
  const asked = await page.evaluate(() => document.querySelector('.modal h3')?.textContent || '');
  check('stop: stopping before the time asks first', /^Stop before 13:07/.test(asked), asked);
  await click('.modal button:has-text("Stop anyway")');

  /* ------------------------------------------------------ recovery */
  const rec = await page.evaluate(() => {
    const P = window.GWT.pumpCopilot, s = P.session();
    return { phase: s.phase, stopped: s.stoppedAt, sched: P.scheduleAt(s, window.__t),
      countdown: document.querySelector('[data-cp="countdown"]')?.textContent };
  });
  check('recovery: the schedule restarts when the pump stops',
    rec.phase === 'recovery' && rec.sched.next === 0.5 &&
    rec.sched.nextAt === rec.stopped + 30000 && rec.countdown === '0:30', JSON.stringify(rec));
  const stopAt = rec.stopped;
  for (const [m, level] of TIMBO_RECOVERY.slice(0, 5)) {
    await at(stopAt + m * MIN);
    await page.evaluate((l) => window.GWT.pumpCopilot.record(l), level);
  }

  /* -------------------------------------------- reload, and a phone asleep */
  const before = await page.evaluate(() => JSON.stringify(window.GWT.pumpCopilot.session()));
  await page.evaluate(() => window.GWT.app.store.flush());
  // the phone sleeps through the 6, 8 and 10-minute readings, then the page reloads
  await page.evaluate((t) => { sessionStorage.setItem('__t', String(t)); }, stopAt + 10.5 * MIN);
  await page.reload({ waitUntil: 'load' });
  await wire();
  await at(stopAt + 10.5 * MIN);
  await redraw();
  const after = await page.evaluate(() => ({
    session: JSON.stringify(window.GWT.pumpCopilot.session()),
    elapsed: document.querySelector('[data-cp="elapsed"]')?.textContent,
    countdown: document.querySelector('[data-cp="countdown"]')?.textContent,
  }));
  check('reload: the live test comes back from IndexedDB exactly', after.session === before,
    after.session.slice(0, 200));
  check('reload: the clock is the device clock, not a timer that stopped',
    /^Recovery 10\.5 min since the pump stopped at 08:30/.test(after.elapsed || '') &&
    /10-minute/.test(after.countdown || ''), JSON.stringify(after.elapsed) + ' ' + after.countdown);
  const slept = await warnings();
  const missed = slept.find((w) => w[0] === 'readings_missed');
  check('phone asleep: the readings it slept through are named, not invented',
    !!missed && missed[1].includes('6, 8-minute readings'), JSON.stringify(missed));

  for (const [m, level] of TIMBO_RECOVERY.slice(5)) {
    await at(stopAt + m * MIN);
    await page.evaluate(([l, mm]) => window.GWT.pumpCopilot.record(l, { min: mm }), [level, m]);
  }
  await redraw();
  const recovered = await liveChart('Drawdown as read');
  // a crew that read nothing while it pumped has a recovery alone
  const all = await page.evaluate(() => {
    const s = window.GWT.pumpCopilot.session(), readings = s.readings;
    s.readings = readings.filter((r) => r.phase === 'recovery');
    return readings;
  });
  await redraw();
  const alone = await liveChart('Drawdown as read');
  await page.evaluate((readings) => { window.GWT.pumpCopilot.session().readings = readings; }, all);
  await redraw();
  check('plot: its key names the recovery and the pumping only while there are readings of each',
    !recovered.faults.length && !alone.faults.length &&
    recovered.key.slice(0, 2).join() === 'Pumping,Recovery' && alone.key[0] === 'Recovery',
    JSON.stringify([recovered, alone]));
  await click('button[data-cp="save"]');
  const timbo = await lastDownload(1);
  check('workbook: written once the pump has stopped', !!timbo &&
    timbo.name === 'bh_1_pumping_test_2026-10-03.xlsx', timbo && timbo.name);
  const back = await readBack(timbo.bytes);
  const t = back.test;
  check('workbook: this app\'s reader reads it back as the test that was run',
    t.type === 'constant+recovery' && t.swl === 9.44 && t.pump === 67 && t.depth === 70 &&
    t.ref === 'BH-1' && t.steps.length === 1 &&
    JSON.stringify(t.steps[0].t) === JSON.stringify(TIMBO_PUMPING.map((r) => r[0])) &&
    JSON.stringify(t.steps[0].wl) === JSON.stringify(TIMBO_PUMPING.map((r) => r[1])) &&
    Math.abs(t.steps[0].q - 2.927) < 1e-9 &&
    JSON.stringify(t.recoveryT) === JSON.stringify(TIMBO_RECOVERY.map((r) => r[0])) &&
    JSON.stringify(t.recoveryWl) === JSON.stringify(TIMBO_RECOVERY.map((r) => r[1])),
  JSON.stringify(t));
  check('workbook: the GPS fix is in the header as UTM, zone 28N',
    t.zone === 28 && Math.abs(t.easting - 694800) < 2000 && Math.abs(t.northing - 935900) < 2000,
    `${t.easting} ${t.northing} ${t.zone}`);
  const header = back.sheets[0].rows.map((r) => r.join('|')).join('\n');
  check('workbook: the device clock is in the header',
    header.includes('Device clock, pump started|2026-10-03T08:00:00+00:00') &&
    header.includes('Device clock, pump stopped|2026-10-03T08:30:') &&
    header.includes('Start time|08:00'), header.slice(0, 800));
  check('workbook: a second sheet keeps the co-pilot\'s log',
    back.sheets[1] && back.sheets[1].name === 'Co-pilot log' &&
    back.sheets[1].rows.some((r) => r[3] === 'bucket'), JSON.stringify(back.sheets.map((s) => s.name)));
  check('workbook: the same, cell for cell, as fixtures/copilot_dr_timbo.xlsx',
    await fixture('copilot_dr_timbo.xlsx', timbo.bytes));

  // the sheet becomes the project's pumping test, through the same reader as an upload
  await page.click('button:has-text("Use it as this project")');
  await page.waitForFunction(() => window.GWT.app.store.get('nav') === 'pumping' &&
    window.GWT.app.derived.test && window.GWT.app.recomputeState.running === 0,
  null, { timeout: 60000 });
  const used = await page.evaluate(() => {
    const d = window.GWT.app.derived;
    return { q: d.test.steps[0].discharge_m3_per_h, tc: d.analysis && d.analysis.casing_storage_min };
  });
  check('project: the written sheet is the project\'s pumping test, analysed as any other',
    Math.abs(used.q - 2.927) < 1e-9 && used.tc > 100 && used.tc < 130, JSON.stringify(used));

  /* -------------------------------------------- Kuntolo: no discharges */
  await page.evaluate(() => { window.GWT.pumpCopilot.discard(); window.GWT.app.goto('pumpcopilot'); });
  await page.waitForTimeout(50);
  const K0 = START + 24 * 60 * MIN;
  await at(K0);
  await setUp({ community: 'Kuntoloh', client: 'ACF', boreholeRef: 'KTL-01', operator: 'WiNGiN',
    district: 'Port Loko', testType: 'step', steps: 3, stepLengthMin: 60, casingIn: 5,
    riserIn: 1.25, depthM: 70, pumpSettingM: 60, staticM: 19.28, plannedRate: 1 });
  await page.evaluate(() => window.GWT.pumpCopilot.start());
  let intakeAt = null;
  for (let k = 0; k < KUNTOLO_STEPS.length; k++) {
    if (k) {
      await at(K0 + 60 * k * MIN);
      await page.evaluate(() => window.GWT.pumpCopilot.nextStep(null));
    }
    for (const [m, level] of KUNTOLO_STEPS[k]) {
      await at(K0 + m * MIN);
      await page.evaluate(([l, mm]) => window.GWT.pumpCopilot.record(l, { min: mm }), [level, m]);
      if (intakeAt === null) {
        const ws = await page.evaluate(() => window.GWT.pumpCopilot
          .evaluate(window.GWT.pumpCopilot.session(), window.__t).warnings.map((w) => w.code));
        if (ws.includes('level_at_intake')) intakeAt = m;
      }
    }
  }
  check('Kuntolo: the level at the pump intake is warned of at the first reading below it',
    intakeAt === 125, String(intakeAt));
  await redraw();
  const kw = await warnings();
  check('Kuntolo: the warning is on the page, with the missing discharge',
    codes(kw).includes('level_at_intake') && codes(kw).includes('discharge_missing'),
    JSON.stringify(codes(kw)));
  // opening a sample mid-test replaces the project, not the test in progress
  const kept = await page.evaluate(async () => {
    const before = JSON.stringify(window.GWT.pumpCopilot.session());
    await window.GWT.app.loadSample('rokel');
    const after = JSON.stringify(window.GWT.pumpCopilot.session());
    await window.GWT.app.goto('pumpcopilot');
    return { same: before === after, community: window.GWT.app.store.get('site').community };
  });
  check('a test in progress survives opening another project', kept.same && kept.community !== 'Kuntoloh',
    JSON.stringify(kept));
  await at(K0 + 130 * MIN + 1000);
  await page.evaluate(() => window.GWT.pumpCopilot.stopPump());
  const kStop = await page.evaluate(() => window.GWT.pumpCopilot.session().stoppedAt);
  for (const [m, level] of KUNTOLO_RECOVERY) {
    await at(kStop + m * MIN);
    await page.evaluate(([l, mm]) => window.GWT.pumpCopilot.record(l, { min: mm }), [level, m]);
  }
  await redraw();
  const blocked = await page.evaluate(async () => {
    const P = window.GWT.pumpCopilot;
    let refused = '';
    try { await P.save(); } catch (e) { refused = e.message; }
    return {
      refused, downloads: window.__downloads.length,
      disabled: document.querySelector('button[data-cp="save"]')?.disabled,
      said: document.querySelector('[data-cp="save-blocked"]')?.textContent || '',
    };
  });
  check('Kuntolo: the sheet cannot be written with no discharges',
    /Step 1 has no discharge/.test(blocked.refused) && /Step 3 has no discharge/.test(blocked.refused) &&
    blocked.disabled === true && blocked.downloads === 1 && /cannot be written yet/.test(blocked.said),
    JSON.stringify(blocked));
  const noReason = await page.evaluate(() => {
    try { window.GWT.pumpCopilot.setNotMeasured(0, '  '); return ''; } catch (e) { return e.message; }
  });
  check('Kuntolo: "not measured" needs a reason', /Say why/.test(noReason), noReason);
  // through the form, for step 1 (the recovery page lets the crew pick the step)
  await page.fill('input[data-cp="not-measured-reason"]', 'No bucket on site; the flow meter was not fitted.');
  await page.dispatchEvent('input[data-cp="not-measured-reason"]', 'change');
  await click('button:has-text("Record as not measured")');
  const stillBlocked = await page.evaluate(() => window.GWT.pumpCopilot
    .saveProblems(window.GWT.pumpCopilot.session()));
  check('Kuntolo: one step explained is not enough while two are not',
    stillBlocked.length === 2 && /Step 2/.test(stillBlocked[0]), JSON.stringify(stillBlocked));
  await page.evaluate(() => {
    /* a reason that names a rate is still a reason, not a measured rate */
    window.GWT.pumpCopilot.setNotMeasured(1, 'Bucket overflowed; a discharge of 1.2 m3/h by eye.');
    window.GWT.pumpCopilot.setNotMeasured(2, 'No bucket on site; the flow meter was not fitted.');
  });
  await redraw();
  await click('button[data-cp="save"]');
  const kuntolo = await lastDownload(2);
  check('Kuntolo: with a reason for every step, the sheet is written',
    kuntolo && kuntolo.name === 'ktl_01_pumping_test_2026-10-04.xlsx', kuntolo && kuntolo.name);
  const kb = (await readBack(kuntolo.bytes)).test;
  check('Kuntolo: read back as three steps with no discharge, and flagged so',
    kb.type === 'step+recovery' && kb.steps.length === 3 &&
    kb.steps.every((s) => s.q === null) && kb.flags.includes('missing_discharge') &&
    !kb.flags.includes('discharge_from_text') && !kb.flags.includes('discharge_ambiguous') &&
    kb.flags.includes('level_below_pump') &&
    JSON.stringify(kb.steps.map((s) => s.t)) ===
      JSON.stringify(KUNTOLO_STEPS.map((st) => st.map((r) => r[0]))),
  JSON.stringify(kb).slice(0, 600));
  const note = (await readBack(kuntolo.bytes)).sheets[0].rows[7] || [];
  check('Kuntolo: the reason is on the sheet itself',
    note[0] === 'Discharge note' && /^Not measured \(step 1: No bucket/.test(note[1] || ''),
    JSON.stringify(note));
  check('workbook: the same, cell for cell, as fixtures/copilot_kuntolo.xlsx',
    await fixture('copilot_kuntolo.xlsx', kuntolo.bytes));

  /* ---------------------------------- a discharge that drifts; a stable T */
  await page.evaluate(() => { window.GWT.pumpCopilot.discard(); window.GWT.app.render(); });
  const D0 = START + 48 * 60 * MIN;
  await at(D0);
  /* a borehole in a 50 m2/day aquifer: Cooper-Jacob drawdown at 5 m3/h,
   * S = 0.001, r = 0.1 m */
  await setUp({ testType: 'constant', casingIn: 5, riserIn: 1.25, depthM: 60, pumpSettingM: 40,
    staticM: 5, plannedRate: 5, plannedMin: 600, boreholeRef: 'SYN-1' });
  await page.evaluate(() => window.GWT.pumpCopilot.start());
  await page.evaluate(() => window.GWT.pumpCopilot.addDischarge(5.0, 'flow meter'));
  const synthetic = (m) => 5 + (5 * 24) / (4 * Math.PI * 50) *
    Math.log(2.25 * 50 * (m / 1440) / (0.1 * 0.1 * 0.001));
  let m = 0;
  while (m < 600) {
    m = await page.evaluate((x) => window.GWT.pumpCopilot.nextSlot(x), m);
    await at(D0 + m * MIN);
    await page.evaluate((l) => window.GWT.pumpCopilot.record(l), Math.round(synthetic(m) * 100) / 100);
    if (m === 40) {
      /* five minutes before the 50-minute reading is not the 50-minute reading */
      await at(D0 + 45 * MIN);
      const r45 = await page.evaluate((l) => window.GWT.pumpCopilot.record(l),
        Math.round(synthetic(45) * 100) / 100);
      check('reading: one taken at 45 minutes is written at 45, not at the 50 to come',
        r45.min === 45 && !r45.scheduled, JSON.stringify(r45));
    }
    if (m === 20) {
      await page.evaluate(() => window.GWT.pumpCopilot.addDischarge(5.4, 'flow meter'));
      await redraw();
      const dw = await warnings();
      const drift = dw.find((w) => w[0] === 'discharge_drift');
      check('drift: 5.0 to 5.4 m3/h, 8 percent, is warned of', !!drift && /drifted 8\.0 percent/.test(drift[1]),
        JSON.stringify(dw));
      await page.evaluate(() => window.GWT.pumpCopilot.addDischarge(5.0, 'flow meter'));
    }
  }
  await redraw();
  await page.waitForFunction(() => document.querySelector('[data-cp="estimate"]')
    ?.getAttribute('data-state'));
  const stable = await page.evaluate(() => ({
    state: document.querySelector('[data-cp="estimate"]').getAttribute('data-state'),
    text: document.querySelector('[data-cp="estimate"]').textContent,
    modes: window.GWT.engine.history().filter((h) => h.type === 'cooperJacob').map((h) => h.mode),
  }));
  check('estimate: after storage, a steady T says the test can stop at the planned time',
    stable.state === 'fit:stable' && stable.text.includes('T has changed less than 10 percent over ' +
      'the last log cycle. The test can stop at the planned time, 18:00.'), JSON.stringify(stable));
  /* the same settled line on a test planned shorter than the analysis's
   * minimum: a steady T is not a long enough test */
  const short = await page.evaluate(async () => {
    const P = window.GWT.pumpCopilot;
    const est = await P.liveEstimate(P.session(), window.__t);
    return P.estimateNote(Object.assign({}, est, { plannedStop: est.stopBefore - 60 * 60000 }));
  });
  check('estimate: a settled T on a test planned too short does not say it can stop',
    !short.includes('can stop at the planned time') && /do not stop before/.test(short), short);
  /* the clock set back during the test is said, before a reading is written wrong */
  const setBack = await page.evaluate(() => {
    const P = window.GWT.pumpCopilot;
    return P.evaluate(P.session(), window.__t - 30 * 60000).warnings.map((w) => w.code);
  });
  check('clock: a device clock set back during the test is warned of',
    setBack.includes('clock_back'), JSON.stringify(setBack));
  check('estimate: the Cooper-Jacob line is the engine\'s, worked out in the worker',
    stable.modes.length > 0 && stable.modes.every((x) => x === 'worker'), JSON.stringify(stable.modes));
  /* the line is fitted at the mean of the step's three rates, 5.0, 5.4 and
   * 5.0 m3/h, so the 50 m2/day comes back scaled by 5.133 / 5 */
  const T = Number((stable.text.match(/T = ([\d.]+)/) || [])[1]);
  const expected = 50 * (15.4 / 3) / 5;
  check('estimate: the synthetic aquifer\'s transmissivity comes back within 2 percent',
    Math.abs(T - expected) / expected < 0.02, `${T} against ${expected}`);

  /* ------------------------------------- a pump started before the page */
  const late = await page.evaluate(() => {
    const P = window.GWT.pumpCopilot;
    P.discard();
    window.__t += 24 * 3600000;
    ['staticM', 'pumpSettingM', 'plannedRate', 'alreadyRunMin'].forEach((k, i) =>
      P.setSetup(k, [5, 40, 2, 10][i]));
    P.start();
    const s = P.session();
    return { started: s.startedAt, now: window.__t, sched: P.scheduleAt(s, window.__t) };
  });
  check('start: a pump already running 10 minutes is on the sheet\'s clock from when it started',
    late.started === late.now - 10 * MIN && Math.abs(late.sched.elapsed - 10) < 1e-9 &&
    late.sched.next === 12, JSON.stringify(late));
  await page.evaluate(() => window.GWT.pumpCopilot.discard());

  /* ---------------------------------------- the drilling log co-pilot */
  await drillingPlayback();

  /* ------------------------------------- the sounding co-pilot's curve */
  await page.evaluate(() => window.GWT.app.goto('vescopilot'));
  await page.waitForFunction(() => !!window.GWT.vesCopilot && !!document.querySelector('#page-host [data-vc="target"]'));
  const curve = async (readings, fitted) => {
    await page.evaluate(async ([list, fit]) => {
      const V = window.GWT.vesCopilot, app = window.GWT.app;
      V.cancelPreview('idle');
      app.store.set('vesCopilot', Object.assign(V.blankSession(), { readings: list.map(([ab2, rho, v]) => (
        { ab2, mn: 1, rho, v_mV: v || null, i_mA: null, at: '2026-10-03T09:00:00Z' })) }));
      await app.render();
      if (!fit) return;
      V.runPreview();
      for (let i = 0; i < 1200 && V.preview().status !== 'done'; i += 1) await new Promise((r) => setTimeout(r, 25));
    }, [readings, fitted]);
    return liveChart('Sounding curve');
  };
  /* readings between two of 1, 2 and 5, which left its axis with no number */
  const flat = [[1.5, 299], [2, 297], [3, 292], [4, 284], [5, 276], [7, 260], [10, 246]];
  const seven = await curve(flat);
  check('sounding curve: the phone shows it in letters and numbers that can be read, with its key under it',
    !seven.faults.length && String(seven.key) === 'Reading', JSON.stringify(seven));
  const steep = await curve([[1.5, 420], [2, 380], [3, 310], [4, 940], [5, 190], [7, 140]]);
  const weak = await curve([[1.5, 420, 0.001]]);
  const model = await curve(flat, true);
  check('sounding curve: its key names a reading to repeat, the preview\'s model and plain readings where there are any',
    [steep, weak, model].every((c) => !c.faults.length) && String(steep.key) === 'Reading,Re-measure' &&
    String(weak.key) === 'Re-measure' && String(model.key) === 'Reading,Preview model',
    JSON.stringify([steep, weak, model]));

  /* -------------------------------------------------------- offline */
  const sw = await readFile(new URL('../../docs/sw.js', import.meta.url), 'utf-8');
  check('offline: the co-pilot is precached with the app shell', sw.includes("'js/gwt-pump-copilot.js'"));
  check('offline: the drilling log co-pilot is precached with the app shell',
    sw.includes("'js/gwt-drill-copilot.js'"));

  check('no console errors', consoleErrors.length === 0, consoleErrors.join('\n     '));
} catch (e) {
  check('the playback ran to the end', false, e && e.stack);
} finally {
  await browser.close();
  server.close();
}

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} co-pilot checks passed`);
if (failed.length) process.exit(1);
