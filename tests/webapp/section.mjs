/* The Depth Spine's section in both apps, the browser app's page and the
 * desktop app's component, moved by finger, by mouse and by key.
 *
 *     node tests/webapp/section.mjs
 *
 * One set of rules moves a screen in both, so every pull is made in both and
 * has to leave the same screens. The fingers go through the DevTools
 * protocol: Chromium is handed the raw touches and decides for itself what is
 * a scroll, as it does on a phone. An event made in the page would never show
 * a drag that is taken for one and leaves the screen half way.
 *
 * The component is loaded from its build, in src/groundwater/depth_spine/
 * frontend, with the payload Python makes for it.
 */
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright';
import { serveDocs } from './harness.mjs';

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : '\n     ' + detail}`);
}
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/* What `read` returns once it is `wanted`, or two seconds later. */
async function until(read, wanted) {
  const end = Date.now() + 2000;
  let got = await read();
  while (!same(got, wanted) && Date.now() < end) {
    await sleep(40);
    got = await read();
  }
  return got;
}

/* Dr Timbo, 100 km from the rig's yard: each of the 200 km there and back is
 * 2.50 on the bill. */
const view = JSON.parse(execFileSync(process.env.PYTHON || 'python', ['-c', `
import json
from dataclasses import replace
from groundwater.depth_spine import build_view, load
inputs = replace(load('dr_timbo'), mobilisation_distance_km=100.0)
print(json.dumps(build_view(inputs), allow_nan=False))
`], { encoding: 'utf-8', maxBuffer: 64 * 1024 * 1024 }));

/* The page the component stands in. It answers as Python does: an act that
 * places screens gets a design with them, two that touch joined into one, as
 * the designer joins them, and one that asks for the generated screens gets
 * those. */
const HOST = `<!doctype html><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<body style="margin:0;padding-bottom:1600px">
<iframe src="/index.html" style="border:0;width:100%"></iframe>
<script>
  const frame = document.querySelector('iframe');
  window.args = { view: ${JSON.stringify(view).replace(/</g, '\\u003c')}, ledger: {}, signatory: 'A. Kamara' };
  const generated = args.view.design.screens;
  window.send = () => frame.contentWindow.postMessage({ type: 'streamlit:render', args: structuredClone(args) }, '*');
  const joined = (screens) => screens.sort((a, b) => a[0] - b[0]).reduce((all, [top, base]) => {
    const last = all.at(-1);
    if (last && top <= last.base) last.base = Math.max(last.base, base);
    else all.push({ top, base });
    return all;
  }, []);
  window.addEventListener('message', ({ data }) => {
    if (data.type === 'streamlit:componentReady') send();
    if (data.type === 'streamlit:setFrameHeight') frame.style.height = data.height + 'px';
    if (data.type !== 'streamlit:setComponentValue') return;
    const act = data.value;
    args.applied = act.id;
    args.ledger = JSON.parse(JSON.stringify(act.ledger));
    if ('screens' in act) {
      args.view.design.screens = act.screens ? joined(act.screens) : generated;
      args.view.edited = Boolean(act.screens);
    }
    setTimeout(send, 30);
  });
</script>`;

const GENERATED = [[25, 35], [48, 53], [59, 63]];

/* What the checks need of either app: its section with the generated design,
 * the frame that is in, and what the project holds. */
const APPS = [{
  name: 'browser app',
  serve: {},
  async open(page, base) {
    await page.goto(base + '/index.html');
    await page.waitForFunction(() => window.GWT && window.GWT.app);
    await page.evaluate(async () => {
      const { app } = window.GWT;
      await app.loadSample('dr_timbo');
      await app.inversionsSettled();
      app.store.set('site.supervisor', 'A. Kamara');
    });
    await this.fresh(page);
  },
  fresh: (page) => page.evaluate(() => {
    window.GWT.app.commitSpineScreens(null);
    return window.GWT.app.goto('spine');
  }),
  frame: (page) => page.mainFrame(),
  read: (page) => page.evaluate(() => {
    const { derived, store } = window.GWT.app;
    return { screens: derived.design.screens.map((s) => [s.top_m, s.bottom_m]),
      signed: Object.keys(store.get('spine.ledger') || {}) };
  }),
  words: (page, levels) => page.evaluate(([given, now]) => {
    given.section.levels = now;
    const svg = window.GWT.charts.depthSpine(given, {});
    return Array.from(svg.querySelectorAll('text'), (t) => t.textContent);
  }, [view, levels]),
}, {
  name: 'desktop app',
  serve: {
    root: fileURLToPath(new URL('../../src/groundwater/depth_spine/frontend/', import.meta.url)),
    overlay: { '/host.html': { type: 'text/html', body: HOST } },
  },
  async open(page, base) {
    await page.goto(base + '/host.html');
    await this.frame(page).getByRole('slider').first().waitFor();
    await this.frame(page).evaluate(() => document.fonts.ready);
    await sleep(150);
  },
  fresh(page) { return this.open(page, new URL(page.url()).origin); },
  frame: (page) => page.frame({ url: /index\.html/ }),
  read: (page) => page.evaluate(() => ({
    screens: window.args.view.design.screens.map((s) => [s.top, s.base]),
    signed: Object.keys(window.args.ledger),
  })),
  async words(page, levels) {
    await page.evaluate((now) => { window.args.view.section.levels = now; window.send(); }, levels);
    await sleep(150);
    return this.frame(page).locator('.spine-drawing text').allTextContents();
  },
}];

/* A screen, or its top or its base, as both apps name them. */
const part = (frame, screen, edge) => (edge === 'body'
  ? frame.locator('[data-edge="body"], .spine-body').nth(screen - 1)
  : frame.getByRole('slider', { name: `${edge} of screen ${screen},` }));

/* The middle of something in the window, and once it is in its middle. */
async function where(node) {
  const box = await node.boundingBox();
  return { x: box.x + box.width / 2, y: box.y + box.height / 2 };
}
async function centred(node) {
  await node.evaluate((n) => n.scrollIntoView({ block: 'center', inline: 'center', behavior: 'instant' }));
  return where(node);
}
const near = (a, b) => Math.hypot(a.x - b.x, a.y - b.y) < 2;

const depth = async (frame, screen, edge) =>
  Number(await part(frame, screen, edge).getAttribute('aria-valuenow'));

const sign = (frame) => frame.getByRole('button', { name: 'Accept the design' }).click();

/* A finger put down, drawn along and lifted, or taken away by the phone. */
async function finger(page, { x, y }, dy, end = 'touchEnd') {
  const cdp = await page.context().newCDPSession(page);
  const touch = (type, ...touchPoints) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints });
  await touch('touchStart', { x, y });
  for (let i = 1; dy && i <= 15; i += 1) {
    await sleep(16);
    await touch('touchMove', { x, y: y + (dy * i) / 15 });
  }
  await touch(end);
  await cdp.detach();
}

async function mouse(page, { x, y }, dx, dy, button = 'left') {
  await page.mouse.move(x, y);
  await page.mouse.down({ button });
  await page.mouse.move(x + dx, y + dy, { steps: dx || dy ? 10 : 1 });
  await page.mouse.up({ button });
}

/* What a pull with the mouse leaves: which screen, held by what, how far. */
const PULLS = [
  ['a screen pushed past the bottom of the hole keeps its length', 3, 'body', 300,
    [[25, 35], [48, 53], [64, 68]]],
  ['a screen pushed past the ground keeps its length', 1, 'body', -400,
    [[0, 10], [48, 53], [59, 63]]],
  ['a top pulled past its base stops half a metre above it', 2, 'Top', 120,
    [[25, 35], [52.5, 53], [59, 63]]],
  ['a base pulled past its top stops half a metre below it', 2, 'Base', -120,
    [[25, 35], [48, 48.5], [59, 63]]],
];

const browser = await chromium.launch({ args: ['--no-sandbox', '--disable-dev-shm-usage'] });
for (const app of APPS) {
  const { server, base } = await serveDocs(app.serve);
  const errors = [];
  const open = async (options) => {
    /* a page that glides to its place is still on the way when a hand comes */
    const context = await browser.newContext({ serviceWorkers: 'block', reducedMotion: 'reduce', ...options });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(e.message));
    await app.open(page, base);
    return page;
  };
  const say = (words) => `${app.name}: ${words}`;
  const untouched = { screens: GENERATED, signed: ['design'] };

  // --- a finger, on a phone and on a wide screen ----------------------------
  for (const width of [390, 1300]) {
    const page = await open({ viewport: { width, height: 844 }, hasTouch: true, isMobile: width < 600 });
    await sign(app.frame(page));
    await until(() => app.read(page), untouched);

    let at = await centred(part(app.frame(page), 1, 'Base'));
    await finger(page, at, 0);
    await finger(page, at, 60, 'touchCancel');
    await sleep(150);
    const left = await app.read(page);
    check(say(`a tap, and a drag the phone breaks off, move nothing at ${width} px`),
      same(left, untouched) && await depth(app.frame(page), 1, 'Base') === 35, JSON.stringify(left));

    /* how many metres a pixel of the drawing is, from two depths on it */
    at = await centred(part(app.frame(page), 1, 'Base'));
    const from = (await part(app.frame(page), 1, 'Top').boundingBox()).y;
    const to = (await part(app.frame(page), 3, 'Base').boundingBox()).y;
    const metres = (63 - 25) / (to - from);
    await finger(page, at, 60);
    const base35 = Math.round((35 + 60 * metres) * 10) / 10;
    const pulled = await until(() => app.read(page),
      { screens: [[25, base35], [48, 53], [59, 63]], signed: [] });
    check(say(`a finger pulls the base of a screen all the way at ${width} px`),
      Math.abs(pulled.screens[0][1] - base35) < 0.11 && pulled.screens[0][0] === 25 && !pulled.signed.length,
      `${JSON.stringify(pulled)}, for ${base35}`);

    /* signed again and pulled back up: the signature goes once more, and on a
     * phone a line above the drawing goes with it */
    await sign(app.frame(page));
    await until(() => app.read(page), { screens: pulled.screens, signed: ['design'] });
    at = await centred(part(app.frame(page), 1, 'Base'));
    await finger(page, at, -60);
    const back = await until(() => app.read(page), { screens: GENERATED, signed: [] });
    const after = await where(part(app.frame(page), 1, 'Base'));
    check(say(`the drawing keeps its place, with the handle where the finger left it, at ${width} px`),
      !back.signed.length && near(after, { x: at.x, y: at.y - 60 }), JSON.stringify([back, at, after]));

    await app.fresh(page);
    at = await centred(part(app.frame(page), 1, 'body'));
    await finger(page, at, -120);
    const top25 = Math.round((25 - 120 * metres) * 10) / 10;
    const swiped = await until(() => app.read(page),
      { screens: [[top25, top25 + 10], [48, 53], [59, 63]], signed: [] });
    check(say(`a finger on a screen moves it whole at ${width} px`),
      Math.abs(swiped.screens[0][0] - top25) < 0.11 &&
      Math.abs(swiped.screens[0][1] - swiped.screens[0][0] - 10) < 0.01, `${JSON.stringify(swiped)}, for ${top25}`);

    await app.fresh(page);
    at = await centred(part(app.frame(page), 2, 'Base'));
    await finger(page, { x: Math.max(20, at.x - 100), y: at.y }, -150);
    await sleep(150);
    const scrolled = await where(part(app.frame(page), 2, 'Base'));
    const beside = await app.read(page);
    check(say(`a finger beside the hole scrolls the page at ${width} px`),
      scrolled.y < at.y - 100 && same(beside.screens, GENERATED),
      `${at.y} to ${scrolled.y}, ${JSON.stringify(beside.screens)}`);
    await page.context().close();
  }

  // --- the mouse ------------------------------------------------------------
  const page = await open({ viewport: { width: 1300, height: 900 } });
  await sign(app.frame(page));
  await until(() => app.read(page), untouched);
  const handle = await centred(part(app.frame(page), 1, 'Base'));
  await mouse(page, handle, 0, 0);
  await mouse(page, handle, 6, 0);
  await mouse(page, await centred(part(app.frame(page), 1, 'body')), 0, 60, 'right');
  await sleep(150);
  const clicked = await app.read(page);
  check(say('a click, a slip sideways and the right button move nothing, and the signature stays'),
    same(clicked, untouched), JSON.stringify(clicked));

  for (const [words, screen, edge, dy, wanted] of PULLS) {
    await app.fresh(page);
    await mouse(page, await centred(part(app.frame(page), screen, edge)), 0, dy);
    const { screens } = await until(() => app.read(page), { screens: wanted, signed: [] });
    check(say(words), same(screens, wanted), JSON.stringify(screens));
  }

  // --- the arrow keys -------------------------------------------------------
  /* the handle the keyboard is on, and the depth it is drawn at */
  const focus = () => app.frame(page).evaluate(() => {
    const on = document.activeElement;
    return [(on.getAttribute('aria-label') || on.tagName).split(',')[0], on.getAttribute('aria-valuenow')];
  });
  await app.fresh(page);
  await sign(app.frame(page));
  await until(() => app.read(page), untouched);
  await part(app.frame(page), 1, 'Top').focus();
  await page.keyboard.press('ArrowDown');
  const drawn = await focus();
  await page.keyboard.press('ArrowUp');
  await sleep(800);
  const back = await app.read(page);
  check(say('a key moves the drawing at once, and one taken back changes nothing'),
    same(drawn, ['Top of screen 1', '25.1']) && same(back, untouched), JSON.stringify([drawn, back]));

  const stood = await where(part(app.frame(page), 3, 'Base'));
  for (let i = 0; i < 5; i += 1) await page.keyboard.press('ArrowDown');
  await page.keyboard.press('Shift+ArrowDown');
  const keyed = await until(() => app.read(page), { screens: [[26.5, 35], [48, 53], [59, 63]], signed: [] });
  check(say('the keys go 0.1 m a press and 1 m with Shift, and the handle keeps the focus'),
    same(keyed, { screens: [[26.5, 35], [48, 53], [59, 63]], signed: [] }) &&
    same(await focus(), ['Top of screen 1', '26.5']), JSON.stringify([keyed, await focus()]));
  const stands = await where(part(app.frame(page), 3, 'Base'));
  check(say('the drawing keeps its place under the keys'), near(stands, stood), JSON.stringify([stood, stands]));

  /* Until the keys rest the figures are of the design before. A signature
   * given then was taken, and went with the move half a second later. */
  if (app.name === 'desktop app') {
    await app.fresh(page);
    await part(app.frame(page), 1, 'Top').focus();
    await page.keyboard.press('ArrowDown');
    const early = await app.frame(page).getByRole('button', { name: 'Accept the design' }).isEnabled();
    await sign(app.frame(page));
    await sleep(800);
    const late = await app.read(page);
    check(say('a design is signed with the screens where the keys leave them, and not before'),
      !early && same(late, { screens: [[25.1, 35], [48, 53], [59, 63]], signed: ['design'] }),
      JSON.stringify([early, late]));
  }

  /* screen 2 pulled into screen 1: the third is now the second, and a key
   * pressed again must not go to it */
  await app.fresh(page);
  await part(app.frame(page), 2, 'Top').focus();
  for (let i = 0; i < 14; i += 1) await page.keyboard.press('Shift+ArrowUp');
  const one = await until(() => app.read(page), { screens: [[25, 53], [59, 63]], signed: [] });
  await sleep(100);
  await page.keyboard.press('Shift+ArrowUp');
  await sleep(800);
  const next = await app.read(page);
  check(say('the keyboard does not go over to another screen when two are joined'),
    same(one.screens, [[25, 53], [59, 63]]) && same(next.screens.at(-1), [59, 63]),
    JSON.stringify([one.screens, next.screens]));

  /* asked for before the keys have rested for half a second */
  await part(app.frame(page), 1, 'Base').focus();
  await page.keyboard.press('ArrowDown');
  await app.frame(page).getByRole('button', { name: 'Back to the generated design' }).evaluate((n) => n.click());
  await sleep(800);
  const again = await app.read(page);
  check(say('the generated design, asked for right after a key, stays'),
    same(again.screens, GENERATED), JSON.stringify(again.screens));

  // --- the levels -----------------------------------------------------------
  const deep = await app.words(page, { restLevel: 71.25, pumpingLevel: 82.4, stabilised: true, pumpIntake: 84 });
  const under = deep.indexOf('deeper than the hole:');
  check(say('levels and an intake below the bottom of the hole are written under the column'),
    under > 0 && same(deep.slice(under + 1, under + 4),
      ['at rest (SWL) 71.25 m', 'pumping level 82.40 m', 'pump intake 84 m']) && !deep.includes('none recorded'),
    JSON.stringify(deep.slice(-20)));
  const none = await app.words(page, {});
  check(say('a hole with no level at all says so'),
    none.includes('none recorded') && !none.includes('deeper than the hole:'), JSON.stringify(none.slice(-20)));

  // --- each app's own -------------------------------------------------------
  if (app.name === 'desktop app') {
    await app.frame(page).getByRole('button', { name: 'Costing' }).click();
    const cells = await app.frame(page).locator('tbody tr').evaluateAll((rows) => rows
      .map((row) => Array.from(row.cells, (cell) => cell.textContent))
      .find((row) => row[1] === 'km'));
    check(say('a unit cost that is not whole dollars is printed to the cent'),
      same(cells.slice(1), ['km', '200', '2.50', '500']), JSON.stringify(cells));
  } else {
    /* what is in hand while a project is opened is of the hole before it */
    await app.fresh(page);
    const held = await centred(part(app.frame(page), 1, 'Base'));
    await page.mouse.move(held.x, held.y);
    await page.mouse.down();
    await page.mouse.move(held.x, held.y + 60, { steps: 10 });
    await page.evaluate(() => window.GWT.app.loadSample('dr_timbo'));
    await page.mouse.up();
    await sleep(150);
    const opened = await app.read(page);
    check('browser app: a screen let go after a project was opened does not move that project\'s',
      same(opened.screens, GENERATED), JSON.stringify(opened.screens));

    /* signed before the keys have rested: the figures in front of the person
     * are of the design before the move, and the move takes the signature */
    await app.fresh(page);
    await part(app.frame(page), 1, 'Top').focus();
    await page.keyboard.press('ArrowDown');
    const accept = async () => {
      await page.getByRole('button', { name: 'Accept the design' }).evaluate((n) => n.click());
      return app.read(page);
    };
    const signedAt = [await accept(), await accept()];
    await sleep(800);
    signedAt.push(await app.read(page));
    const moved = [[25.1, 35], [48, 53], [59, 63]];
    check('browser app: a signature asked for right after a key waits for the design with the screen moved, and stays',
      same(signedAt, [{ screens: moved, signed: [] }, { screens: moved, signed: ['design'] },
        { screens: moved, signed: ['design'] }]), JSON.stringify(signedAt));

    /* the drawing, the summary under it and the table they follow */
    await page.evaluate(() => {
      window.GWT.app.commitSpineScreens(null);
      return window.GWT.app.goto('design');
    });
    const box = page.getByLabel('Bottom (m), row 2');
    const boxStood = await centred(box);
    await box.fill('57');
    await box.press('Tab');
    const said = await page.evaluate(() => ({
      drawing: Array.from(document.querySelectorAll('#page-host figure text'), (t) => t.textContent)
        .filter((text) => /^screen .* m$/.test(text)),
      summary: Array.from(document.querySelectorAll('#page-host table.data td'), (t) => t.textContent)
        .find((text) => text.includes('(slot ')),
      focus: document.activeElement.getAttribute('aria-label'),
    }));
    check('design page: the drawing and the summary follow a typed screen',
      same(said.drawing, ['screen 25-35 m', 'screen 48-57 m', 'screen 59-63 m']) &&
      said.summary.startsWith('25-35 m; 48-57 m; 59-63 m'), JSON.stringify(said));
    const boxStands = await where(box);
    check('design page: the table keeps the focus and its place in the window',
      said.focus === 'Remove row 2' && near(boxStands, boxStood), JSON.stringify([said.focus, boxStood, boxStands]));
  }

  check(say('no error on the page'), errors.length === 0, errors.slice(0, 5).join('\n     '));
  await page.context().close();
  server.close();
}
await browser.close();

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} checks passed`);
process.exit(failed.length ? 1 : 0);
