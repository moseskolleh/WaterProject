/* gwt-app.js - the workspace: navigation, state and every page.
 *
 * One project lives in the store at a time, and the pages follow the lifecycle
 * of a real borehole: site the well, design it, drill it, test it, sample it,
 * cost it, supervise it, hand it over. Each page ends with a route to the next
 * step so a field team is never left wondering what to do with a result.
 *
 * Nothing leaves the browser. Uploaded sheets are parsed in the page, results
 * are held in memory and mirrored to IndexedDB (gwt-store.js), and the project
 * file the user downloads is the copy that is theirs to keep and share.
 */
(function (global) {
  'use strict';

  /** @type {GWTNamespace} */
  var GWT = global.GWT || (global.GWT = {});
  var S = GWT.support, C = GWT.core, charts = GWT.charts, docx = GWT.docx;
  var engine = GWT.engine;

  /* The scripts the first screen does without, fetched by GWT.load (in
   * gwt-data.js) the first time a page or a report needs them, relative to
   * this file. The Overview a phone opens on draws no figure and builds no
   * document, and on a slow link these were seconds of download and parsing
   * between the user and a page that answers. web/build_offline.py
   * precaches every file a GWT.bundles assignment names. */
  GWT.bundles = Object.assign(GWT.bundles || {}, {
    charts: 'gwt-charts.js', geolibre: 'gwt-geolibre.js',
    imageSlot: 'image-slot.js', docx: 'gwt-docx.js',
    pumpCopilot: 'gwt-pump-copilot.js',
    vesCopilot: 'gwt-ves-copilot.js',
    drillCopilot: 'gwt-drill-copilot.js',
  });

  /* What a working page draws with: the map layers, the figures, the map
   * export and the photo slots. A report adds the document writer. */
  var VIEW_BUNDLES = ['geo', 'charts', 'geolibre', 'imageSlot'];
  var REPORT_BUNDLES = VIEW_BUNDLES.concat(['docx']);

  function hasBundles(names) {
    return names.every(function (name) { return GWT.hasBundle(name); });
  }

  /* A promise that every named bundle has run, with the modules they define
   * bound to the names this file uses for them. */
  function need(names) {
    return Promise.all(names.map(function (name) { return GWT.load(name); }))
      .then(bindModules);
  }

  /* Whoever loaded them, the modules are read from GWT, where each bundle
   * puts its own. */
  function bindModules() {
    charts = GWT.charts;
    docx = GWT.docx;
  }
  var el = S.el, $ = S.$, card = S.card, button = S.button, field = S.field;

  /* where an earlier build mirrored the whole session, as one string; read
   * once by gwt-store.js, moved across and removed */
  var STORE_KEY = 'gwt.project.v1';

  /* The navigation, in the order it is drawn: where to start, the borehole's
   * own steps in the order the work is done, the tools used in the field
   * along the way, the programme the borehole belongs to, and what is looked
   * up. The Streamlit app lists its pages in the same groups and order; a
   * page only one app has simply appears there. */
  /** @type {Array<[string, string[][]]>} */
  var NAV_GROUPS = [
    ['Start', [
      ['overview', 'Overview'],
      ['guided', 'Guided start'],
      ['training', 'Training'],
    ]],
    ['Borehole', [
      ['site', 'Site & maps'],
      ['ves', 'Geophysics (VES)'],
      ['design', 'Borehole design'],
      ['pumping', 'Pumping test'],
      ['quality', 'Water quality'],
      ['costing', 'Costing & BoQ'],
      ['procurement', 'Procurement'],
      ['supervision', 'Supervision'],
      ['handover', 'Handover'],
    ]],
    ['Field tools', [
      ['vescopilot', 'VES co-pilot'],
      ['drillcopilot', 'Drilling co-pilot'],
      ['pumpcopilot', 'Pumping co-pilot'],
      ['spine', 'Depth Spine'],
      ['extract', 'Scanned sheets'],
      ['templates', 'Templates'],
    ]],
    ['Programme', [
      ['waterpoints', 'Water points'],
      ['coverage', 'Coverage gap'],
      ['portfolio', 'Portfolio'],
      ['registry', 'Asset registry'],
      ['report', 'Report on a borehole'],
    ]],
    ['Reference', [
      ['verify', 'Verify a document'],
      ['settings', 'Settings'],
      ['about', 'About & method'],
    ]],
  ];
  /* the group whose pages are the steps of the work, numbered and ticked */
  var NAV_STEPS = 'Borehole';

  function blankState() {
    return {
      nav: 'overview',
      site: {
        client: '', project: '', community: '', chiefdom: '', district: '',
        project_ref: '', easting: null, northing: null, elevation_m: null,
        date: '', supervisor: '', contractor: '', country: 'Sierra Leone',
      },
      config: {},
      /* the calibration set in force in this browser (PLAN.md step 5.3),
       * null for the provisional default: see keepBrowserState */
      calibration: null,
      /* reports from plates and by SMS waiting on this phone, and those held
       * for a person to confirm (PLAN.md step 7.1): see keepBrowserState */
      reports: { queue: [], held: [] },
      sources: {},
      ves: { preferredOrder: [] },
      /* manualDischarges: the discharges typed, by test and step: see takeTest */
      pumping: { manualDischarges: {} },
      design: { screens: null, totalDepth: null, pumpIntake: null },
      /* the hole the design, the signatures and the overburden typed are of
       * (C.holeKey of its log, '' before there is a log), and those put away
       * for other holes, by key: see takeHole */
      hole: '', holes: {},
      /* the hole the site details are of, with its names as its log has them,
       * what its sheets say of each detail, the details put away for other
       * holes, by key, with what was typed and photographed there, and their
       * tests and samples, by name: see takeSite and takeSheets */
      siteOf: { hole: '', log: null, given: {}, others: {}, sheets: {} },
      costing: {
        /* overburden_m: null takes it from the drilling log or the sounding */
        overburden_m: null, mobilisation_km: 0, wq_samples: 1, handpumps: 1,
        overheads: 15, margin: 20, contingency: 10, vat: 0,
        exchange: 23, programme_n: 1, success_rate: 100, inter_site_km: 15,
        rateOverrides: {},
      },
      /* evidence: the photograph each checklist item that needs one has,
       * keyed by item id, as a photo slot keeps it */
      supervision: { responses: {}, notes: [], checks: {}, evidence: {} },
      handover: { committee: [], notes: [], date: '', pumpType: '', tariffNote: '',
        /* for the community handover sheet (PLAN.md step 9.1): the hours the
         * pump is used each day, the identifier on the borehole's plate, and
         * the language it is printed in ('' is English; step 9.2) */
        hoursPerDay: null, assetId: '', language: '' },
      photos: {},
      /* ask this device for its position when a photograph carries none */
      photoPosition: false,
      coverage: { level: 'district' },
      waterpoints: { radius: 1000 },
      /* signatory: the name typed there; null until one is */
      spine: { stage: 'design', ledger: {}, signatory: null },
      extraction: { model: '' },
      /* per report kind: { requirementKey: {reason, by} } */
      overrides: {},
      asset: null,
      /* the hole the asset record and the documents issued are of, and those
       * put away for other holes, by key: see takeRecords */
      records: { hole: '', others: {} },
      seasonal: {},
      /* site: the site details the contract was awarded for. due: the
       * contract's completion date, for the contractor scorecards */
      procurement: { contract: null, decision: null, site: null, measured: {}, variations: [],
        number: 1, date: '', previous: 0, due: '' },
      /* 'auto' follows the device's light or dark setting; the theme button
       * goes round auto, light, dark */
      theme: 'auto',
      /* the soundings' inversions, keyed by what they were computed from
       * (C.inversionCacheKey), so reopening a survey does not invert it
       * again. A cache the app may use and may throw away, never a result:
       * see runInversions. */
      inversionCache: {},
      /* the survey's predictions beside what the borehole found (PLAN.md
       * step 5.1): C.cleanLedger's shape. The project file carries it at its
       * top level, as the Python app's file does, so either app's portfolio
       * can pool it. */
      ledger: { drilled: null, entries: [], project_id: null },
      /* the issue record of every document issued from the project (PLAN.md
       * step 8.1), C.cleanIssueRecords's shape, likewise at the top of the
       * project file */
      issued: [],
    };
  }

  /* Autosave is a mirror of the session into the browser's storage, and it is
   * the only thing standing between a browser refresh and a lost day of
   * fieldwork. It fails silently by design - quota is finite and photos are
   * large - so the failure has to be said out loud, and it has to keep being
   * said until the user has a project file on disk. */
  function renderAutosaveBanner(broken, kept, elsewhere) {
    var host = document.getElementById('autosave-banner');
    if (!host) return;
    S.clear(host);
    if (!broken) return;
    /* A second tab on the same browser would otherwise save over the first
     * record by record, and the copy on disk would be a session neither of
     * them had. Only one tab saves (gwt-store.js), and this is what the
     * other one says. */
    if (elsewhere) {
      S.append(host, el('div.callout.callout-bad', [
        el('p', el('strong', 'Another tab is saving this project')),
        el('p', 'The toolkit is open in another tab or window of this ' +
          'browser, and that one is keeping the saved copy. Nothing entered ' +
          'in this tab is saved: refreshing or closing it loses that. Carry ' +
          'on in the other tab, or continue here - this tab then opens the ' +
          'copy the other one saved, and the other stops saving.'),
        el('div.btn-row', [
          button('Continue here', continueHere),
          button('Save project', saveProject, { variant: 'ghost' }),
        ]),
      ]));
      return;
    }
    /* Two failures wear the same red banner and call for different urgency:
     * losing the last few minutes, or losing the whole day. Saying the first
     * when it is the second promises a backup that is not there, on exactly
     * the browsers - a private window, a tablet whose storage was full before
     * the app opened - where the user most needs to be told to save a file. */
    S.append(host, el('div.callout.callout-bad', [
      el('p', el('strong', kept ? 'Autosave has stopped'
        : 'Nothing is being autosaved')),
      el('p', kept
        ? 'This browser will not take a new copy of the session — usually ' +
          'because its storage is full, often from photographs. The copy it ' +
          'already had is still there, but it stops here: anything entered ' +
          'from now on is in this tab only, and refreshing or closing it ' +
          'loses that. Save a project file now.'
        : 'This browser has not managed to store the session even once — its ' +
          'storage is full, or switched off, as it is in a private window. ' +
          'There is no copy to go back to: everything entered so far is in ' +
          'this tab only, and refreshing or closing it loses all of it. Save ' +
          'a project file now, before anything else.'),
      button('Save project', saveProject),
    ]));
  }

  /* The inversion cache is the one part of the session that can always be
   * worked out again, so the storage keeps it apart and lets it be refused
   * for want of room without that stopping the rest being kept; a refresh
   * then inverts the survey once more. */
  var storage = GWT.storage.create({
    /* another tab took the saving over: the next write is refused, and the
     * banner says so; this makes it say so now */
    onLost: function () { store.persist(); },
  });

  var store = S.createStore(blankState(), {
    storage: storage,
    onPersistError: function (e, kept) {
      var elsewhere = !!e && e.name === 'OpenElsewhereError';
      renderAutosaveBanner(true, kept, elsewhere);
      S.toast(elsewhere ? 'Another tab is saving this project; this one is not.'
        : kept ? 'Autosave has stopped — save a project file now.'
          : 'Nothing has been autosaved — save a project file now.',
        'error', 12000);
    },
    onPersistRecovered: function () {
      renderAutosaveBanner(false);
      S.toast('Autosave is working again.', 'ok');
    },
  });

  /* The API key is deliberately NOT part of the persisted state.
   *
   * It used to be, and the store mirrored the whole state into localStorage
   * on every change - so the key sat unencrypted on disk, survived closing the
   * tab, closing the browser and handing the laptop to the next person, and
   * was readable by anything with script access to this origin. It now lives
   * here, in memory for this tab, and reaches storage only if the user asks
   * for it and then only sessionStorage, which the browser drops when the tab
   * closes. That removes durability at rest and cross-restart exposure; it is
   * not, and is not claimed to be, a defence against script running in this
   * page. */
  var CREDENTIAL_KEY = 'gwt.credential.v1';
  var credential = { key: '', remember: false };

  function getApiKey() {
    return credential.key;
  }

  function setApiKey(value, remember) {
    credential.key = String(value || '').trim();
    credential.remember = !!remember;
    try {
      if (credential.remember && credential.key) {
        sessionStorage.setItem(CREDENTIAL_KEY, credential.key);
      } else {
        sessionStorage.removeItem(CREDENTIAL_KEY);
      }
    } catch (e) { /* private modes throw; the key simply stays in memory */ }
  }

  function forgetApiKey() {
    credential = { key: '', remember: false };
    try { sessionStorage.removeItem(CREDENTIAL_KEY); } catch (e) { /* ignore */ }
    /* sweep any copy left in long-term storage by an earlier build */
    try {
      var raw = localStorage.getItem(STORE_KEY);
      if (raw) {
        var saved = JSON.parse(raw);
        if (saved && saved.extraction && saved.extraction.apiKey) {
          delete saved.extraction.apiKey;
          localStorage.setItem(STORE_KEY, JSON.stringify(saved));
        }
      }
    } catch (e) { /* ignore */ }
  }

  function restoreApiKey() {
    try {
      var value = sessionStorage.getItem(CREDENTIAL_KEY);
      if (value) credential = { key: value, remember: true };
    } catch (e) { /* ignore */ }
  }

  /* Derived results are recomputed rather than persisted: they are large,
   * they are cheap to rebuild, and a stale analysis beside fresh data is the
   * one thing a report must never contain. The inversions are the exception
   * that is not cheap, and the state keeps them only as a cache keyed by
   * everything they were computed from, so a stale one cannot be found. */
  var derived = {
    soundings: null, inversions: null, interpretations: null,
    log: null, test: null, analysis: null, sample: null, assessment: null,
    /* why a test that is loaded has no analysis: stopped, or what it said */
    analysisNote: null,
    design: null, estimate: null, programme: null,
    /* the estimate's inputs and rates, which the cost distribution samples */
    costInputs: null, costRates: null,
    /* brought in by hand rather than computed from the sources: an area
     * inventory, other projects' summaries, an extracted scan */
    waterPoints: null, waterPointsSource: null, waterPointsCapped: false,
    waterPointsSkipped: null,
    /* the radius and centre of the site lookup the water points came from,
     * or null where they are not cut to a circle round the site (a CSV, the
     * national pull): the desk study and the rehabilitate-or-drill call
     * speak of the radius searched, not the box's value since */
    waterPointsRadius: null, waterPointsCentre: null,
    portfolio: null, extraction: null,
    /* the ledgers of the portfolio's files, by the index of their summaries */
    portfolioLedgers: null,
    /* and their works records (PLAN.md step 6.3), null for a file with none */
    portfolioWorks: null,
    /* a calibration set fitted on the Portfolio page and under review: the
     * set and what it was fitted from (calibrationSetsCard) */
    calibrationCandidate: null,
    /* a calibration set pooled from other organisations' files and under
     * review: the set and the set in force it was pooled beside */
    calibrationPooled: null,
    /* the reports of the last import on the Asset registry page, and how
     * many waiting on this phone the page last merged into a borehole's
     * history (PLAN.md step 7.1) */
    reportImport: null, reportsMerged: null,
  };

  /* ------------------------------------------------------------------ chrome */

  function siteLabel() {
    var site = store.get('site');
    return site.community || site.project || site.client || 'Untitled project';
  }

  function renderChrome() {
    var site = store.get('site');
    var chip = $('#site-chip');
    S.clear(chip);
    var meta = [site.district, site.client].filter(Boolean).join(' · ');
    S.append(chip, [
      el('span.site-chip-name', siteLabel()),
      el('span.site-chip-meta', meta ||
        'Load a sample or upload a field sheet to begin'),
    ]);

    /* The buttons are drawn again, and the keyboard on one of them (the
     * theme button, pressed with Enter) would be left on nothing: it is put
     * back on the button in the same place. */
    var actions = $('#top-actions');
    var held = Array.prototype.indexOf.call(actions.children, document.activeElement);
    S.clear(actions);
    var theme = button(themeIcon(), toggleTheme, { variant: 'ghost', title: 'Switch theme' });
    theme.classList.add('btn-icon');
    /* the moon, sun or half circle is not a name a screen reader can say */
    theme.setAttribute('aria-label', 'Switch theme, now ' + themeName());
    /* On a phone the bar is one row, and the two buttons are their verbs:
     * the word "project" is still in each, for a screen reader and for
     * anything that reads the button's text, and the stylesheet takes it
     * off the screen where there is no room for it. */
    S.append(actions, [
      button(['Save', el('span.btn-more', ' project')], saveProject, { variant: 'ghost',
        title: 'Download the whole working session as a .gwt file' }),
      button(['Open', el('span.btn-more', ' project')], openProject, { variant: 'ghost' }),
      theme,
    ]);
    if (held >= 0 && actions.children[held]) actions.children[held].focus();
    renderNav();
  }

  /* The theme is the device's own until the user chooses one: 'auto' leaves
   * the choice to the stylesheet's prefers-color-scheme rule. */
  function themeChoice() {
    var theme = store.get('theme', 'auto');
    return theme === 'dark' || theme === 'light' ? theme : 'auto';
  }

  function themeIcon() {
    var theme = themeChoice();
    return theme === 'dark' ? '☾' : (theme === 'light' ? '☀' : '◐');
  }

  function themeName() {
    var theme = themeChoice();
    return theme === 'auto' ? 'as the device is set' : theme;
  }

  function toggleTheme() {
    var order = ['auto', 'light', 'dark'];
    var next = order[(order.indexOf(themeChoice()) + 1) % order.length];
    store.set('theme', next);
    applyTheme();
    renderChrome();
    render();
  }

  /* The colour a phone paints its own bars with (index.html's two
   * theme-color lines, one for each setting of the device) follows a theme
   * chosen here, and goes back to the device's when the choice is auto. */
  var THEME_COLOURS = { light: '#f6f7f5', dark: '#0d0f0e' };

  function applyTheme() {
    var theme = themeChoice();
    if (theme === 'auto') document.documentElement.removeAttribute('data-theme');
    else document.documentElement.setAttribute('data-theme', theme);
    Array.prototype.forEach.call(document.querySelectorAll('meta[name="theme-color"]'),
      function (meta) {
        var own = meta.getAttribute('data-scheme');
        if (own) meta.setAttribute('content', THEME_COLOURS[theme === 'auto' ? own : theme]);
      });
  }

  /* What is done shows in the navigation, as a tick in place of the step's
   * number, so the next thing to do is visible from anywhere in the
   * workspace. */
  function pageDone(key) {
    switch (key) {
      case 'site': return !!store.get('site.community');
      case 'ves': return !!(derived.interpretations && derived.interpretations.length);
      case 'design': return !!derived.design;
      case 'pumping': return !!derived.analysis;
      case 'quality': return !!derived.assessment;
      case 'costing': return !!derived.estimate;
      case 'supervision': return Object.keys(store.get('supervision.responses') || {}).length > 0;
      case 'handover': return !!(derived.design && derived.analysis);
      default: return false;
    }
  }

  /* Drawn again with every page, so that its ticks and its current page
   * are right; the keyboard on one of its items is put back on the same
   * item, where it used to be dropped on the page body mid-Tab.
   *
   * Every page is a button, in the order the groups list them, and a
   * button's text is its page's name and nothing else. A step of the
   * Borehole group also carries its number, or a tick once it is done:
   * both are drawn by the stylesheet in an empty element hidden from a
   * screen reader, which is told the same thing in words beside the button
   * ("Step 4 of 9, done"), as the button's description. */
  function renderNav() {
    var nav = $('#app-nav');
    var held = nav.contains(document.activeElement)
      ? document.activeElement.getAttribute('data-page') : null;
    S.clear(nav);
    /* the brand, which on a narrow screen is at the head of the drawer
     * rather than above the page */
    var brand = $('.app > .app-brand');
    if (brand) S.append(nav, brand.cloneNode(true));
    var current = store.get('nav');
    NAV_GROUPS.forEach(function (group, g) {
      var steps = group[0] === NAV_STEPS;
      var titleId = 'nav-group-' + g;
      var items = group[1].map(function (page, i) {
        var key = page[0], done = pageDone(key);
        var stateId = 'nav-state-' + key;
        return el('li', [
          el('button.nav-item' + (key === current ? '.active' : '') +
            (done ? '.done' : ''), {
            type: 'button',
            onclick: function () { goto(key); },
            'aria-current': key === current ? 'page' : null,
            'aria-describedby': steps ? stateId : null,
            dataset: { page: key },
          }, [
            steps ? el('span.nav-step', { 'aria-hidden': 'true' }) : null,
            el('span.nav-label', page[1]),
          ]),
          steps ? el('span.sr-only', { id: stateId }, 'Step ' + (i + 1) + ' of ' +
            group[1].length + (done ? ', done' : '')) : null,
        ]);
      });
      S.append(nav, el('div.nav-group' + (steps ? '.nav-group-primary' : ''), {
        role: 'group', 'aria-labelledby': titleId,
      }, [
        el('div.nav-group-title', { id: titleId }, group[0]),
        el((steps ? 'ol' : 'ul') + '.nav-list', items),
      ]));
    });
    var again = held && nav.querySelector('.nav-item[data-page="' + held + '"]');
    if (again) again.focus();
  }

  /* The navigation is a drawer on a narrow screen, behind the toggle in the
   * top bar, with a scrim over the page beside it. The toggle says whether it
   * is open (aria-expanded); opening it puts the keyboard on the page it
   * shows, and Escape, a tap on the scrim, or the keyboard leaving it for the
   * page it covers, closes it. `refocus` sends the
   * keyboard back to the toggle as it closes. */
  function setNavOpen(open, refocus) {
    var nav = $('#app-nav'), toggle = $('#nav-toggle');
    nav.classList.toggle('open', open);
    var scrim = $('#nav-scrim');
    if (scrim) scrim.classList.toggle('open', open);
    toggle.setAttribute('aria-expanded', open ? 'true' : 'false');
    if (open) {
      var here = nav.querySelector('.nav-item[aria-current="page"]') ||
        nav.querySelector('.nav-item');
      if (here) here.focus();
    } else if (refocus) {
      toggle.focus();
    }
  }

  function watchNavToggle() {
    var nav = $('#app-nav'), toggle = $('#nav-toggle');
    toggle.addEventListener('click', function () {
      setNavOpen(!nav.classList.contains('open'));
    });
    /* the scrim is the page behind the drawer: a tap on it shuts the drawer */
    var scrim = $('#nav-scrim');
    if (scrim) scrim.addEventListener('click', function () { setNavOpen(false, true); });
    /* an Escape a dialog has already answered is not this one's */
    document.addEventListener('keydown', function (e) {
      if (e.key === 'Escape' && !e.defaultPrevented && nav.classList.contains('open')) {
        setNavOpen(false, true);
      }
    });
    nav.addEventListener('focusout', function (e) {
      var to = /** @type {Node | null} */ (e.relatedTarget);
      if (nav.classList.contains('open') && to && !nav.contains(to) && to !== toggle) {
        setNavOpen(false);
      }
    });
    /* The skip link names #main, which the router reads as an address it
     * does not know and answers with the Overview: from any other page it
     * went there. It moves the keyboard to the page, and leaves the address
     * as it is. */
    var skip = $('.skip-link');
    if (skip) {
      skip.addEventListener('click', function (e) {
        e.preventDefault();
        $('#main').focus();
      });
    }
  }

  /* ------------------------------------------------------------------ routes */

  /* Every page has an address, #/<page>, and a page that shows several
   * things of one kind gives each an address of its own, #/<page>/<item>: a
   * sounding on the Geophysics page (#/ves/VES-3), the borehole a pumping
   * test was run on (#/pumping/KTL-01). The address is what the back and
   * forward buttons move between, what the user guide links to, and what a
   * QR code on a field sheet can carry. The store's nav is still what a page
   * is drawn from; the address follows it, and it follows the address. */
  var route = { item: '', focused: true };

  function hashFor(key, item) {
    return '#/' + key + (item ? '/' + encodeURIComponent(item) : '');
  }

  /* The page and item an address names. An address that names no page -
   * mistyped, or from a release with a page this one lacks - is the Overview,
   * and says so with `unknown`, so the address bar can be put right. */
  function routeFrom(hash) {
    var text = String(hash || '').replace(/^#\/?/, '');
    if (!text) return { key: '', item: '' };
    var parts = text.split('/');
    var key, item;
    try {
      key = decodeURIComponent(parts[0]);
      item = decodeURIComponent(parts.slice(1).join('/')).trim();
    } catch (e) { key = ''; }
    if (!key || !Object.prototype.hasOwnProperty.call(PAGES, key)) {
      return { key: 'overview', item: '', unknown: true };
    }
    return { key: key, item: item };
  }

  /* Whether the device has been asked for less motion: nothing scrolls
   * smoothly then, here or in the stylesheet. */
  function lessMotion() {
    return !!(global.matchMedia &&
      global.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  /* Draw a page, as goto and the address both ask for it. */
  function show(key, item) {
    store.set('nav', key);
    route.item = item || '';
    route.focused = !route.item;
    var drawn = render();
    setNavOpen(false);
    $('#main').focus({ preventScroll: true });
    if (!route.item) {
      /* the main pane is the scroll container on a wide screen and the page
       * is on a narrow one, so both are sent back to the top */
      var how = /** @type {ScrollBehavior} */ (lessMotion() ? 'auto' : 'smooth');
      $('#main').scrollTo({ top: 0, behavior: how });
      global.scrollTo({ top: 0, behavior: how });
    }
    return drawn;
  }

  /* Go to a page, and to one item on it if an item is named. The address
   * changes with it, which adds a step to the browser's history. The promise
   * is the page drawn, with whatever it had to fetch first. */
  function goto(key, item) {
    if (!Object.prototype.hasOwnProperty.call(PAGES, key)) key = 'overview';
    var address = hashFor(key, item);
    if (global.location && global.location.hash !== address) {
      /* the hashchange this fires finds the page already showing */
      global.location.hash = address;
    }
    return show(key, item);
  }

  /* The address changed under the app: back, forward, a link, or a hand in
   * the address bar. */
  function followAddress() {
    var wanted = routeFrom(global.location.hash);
    if (!wanted.key) wanted = { key: 'overview', item: '' };
    if (wanted.unknown) {
      /* replaced rather than added, so back does not return to it */
      global.location.replace(hashFor('overview'));
    }
    if (wanted.key === store.get('nav') && wanted.item === route.item) return;
    show(wanted.key, wanted.item);
  }

  /* Mark a node as the item an address can name on this page. */
  function itemNode(id, node) {
    if (id && node && node.setAttribute) node.setAttribute('data-item', String(id));
    return node;
  }

  function sameItem(a, b) {
    return String(a).trim().toLowerCase() === String(b).trim().toLowerCase();
  }

  /* After a page is drawn: bring the item its address names into view, once
   * per visit, or say on the page that it is not there. A link printed for
   * one borehole and opened on a project holding another must not look as
   * though it had worked. */
  function showItem(host) {
    if (!route.item) return;
    var found = Array.prototype.find.call(host.querySelectorAll('[data-item]'),
      function (node) { return sameItem(node.getAttribute('data-item'), route.item); });
    if (found) {
      found.classList.add('item-target');
      if (!route.focused) {
        route.focused = true;
        found.scrollIntoView({ block: 'start' });
      }
      return;
    }
    /* not yet: the sheets are still being read or the soundings inverted,
     * and the item may be among what they bring */
    if (recomputeState.running || Object.keys(work).length) return;
    var named = Array.prototype.map.call(host.querySelectorAll('[data-item]'),
      function (node) { return node.getAttribute('data-item'); });
    var head = host.querySelector('.page-head');
    var note = el('div.callout.callout-warn.item-missing', [
      el('p', el('strong', 'Nothing here is called ' + route.item)),
      el('p', 'This address points at ' + route.item + ', which is not in the ' +
        'project open in this browser' + (named.length ? ' (it holds ' +
        S.joinList(named) + ')' : '') + '. Open the project it belongs to, or ' +
        'load its field sheet.'),
    ]);
    if (head && head.nextSibling) host.insertBefore(note, head.nextSibling);
    else host.insertBefore(note, host.firstChild);
  }

  function nextStep(note, label, page) {
    return el('div.next-step', [
      el('p.next-note', note),
      button(label + ' →', function () { goto(page); }),
    ]);
  }

  function pageHead(title, lead, crumb) {
    return el('div.page-head', [
      crumb ? el('div.crumb', crumb) : null,
      el('h1', title),
      lead ? el('p.lead', lead) : null,
    ]);
  }

  /* Shown wherever a national verdict is put in front of the user, for as long
   * as any national value in the standards table is still unconfirmed. Failing
   * an unconfirmed limit is a prompt to check the specification, not a
   * compliance finding - and the difference matters to whoever signs. */
  function provisionalStandardsNote() {
    var params = C.provisionalNationalParameters();
    if (!params.length) return null;
    return el('div.callout.callout-warn', [
      el('p', el('strong', 'National limits are provisional')),
      el('p', C.PROVISIONAL_NATIONAL_NOTE),
      el('p.muted', 'Unconfirmed: ' + params.join(', ') + '.'),
    ]);
  }

  /* ------------------------------------------------------------- computation */

  function config() {
    /* the calibration set in force, refused unless a named person adopted
     * it, as a project file's own settings are not */
    var held = store.get('calibration');
    return C.withConfig(held ? Object.assign({}, store.get('config'), { calibration: held })
      : store.get('config'));
  }

  /* Rebuild every derived result from the stored sources. Called after any
   * upload, any manual entry and on load, so what a page shows and what a
   * report contains are always the same computation.
   *
   * The work is done in the engine worker and the page stays live while it
   * runs, so two recomputes can overlap - a discharge typed while a sample is
   * still loading. The newest wins. An older one's requests are cancelled
   * and it commits nothing, and until the newest commits, the page keeps
   * the last complete set of results rather than half of two. An older one is
   * done when the newest is: whoever asked for it goes on to speak of the
   * results, and a sample was called loaded before anything was read of it. */
  function recompute() {
    var seq = ++recomputeSeq;
    newestRecompute = (async function () {
      recomputeState.running += 1;
      try {
        await recomputeInner(seq);
      } finally {
        recomputeState.running -= 1;
        recomputeState.generation += 1;
      }
      /* an error of the newest one is told to whoever asked for that one */
      if (seq !== recomputeSeq) await newestRecompute.catch(function () {});
    }());
    return newestRecompute;
  }

  var recomputeState = { running: 0, generation: 0 };
  var recomputeSeq = 0;
  /** @type {Promise<void>} */
  var newestRecompute = Promise.resolve();

  /* The order the sheets were always read in, which is the order their
   * notices are shown in. */
  var SOURCE_ROLES = ['ves', 'drilling', 'pumping', 'quality'];
  var SOURCE_LABELS = { ves: 'VES sheet', drilling: 'Drilling log',
    pumping: 'Pumping sheet', quality: 'Water quality sheet' };

  async function recomputeInner(seq) {
    var sources = store.get('sources') || {};
    var cfg = config();
    var notices = [];

    /* Whatever an older recompute is still computing is for sources this one
     * is about to replace. A running inversion is left alone until this one
     * has read the soundings: if they are the ones it is inverting, it
     * carries on (adoptInversions). */
    engine.cancel(['recompute', 'analysePumping']);

    /* Reading a workbook or a Word sheet needs DOMParser, which a worker does
     * not have, so the page reads the sheets and the worker derives the rest
     * from what was read. */
    var input = { config: cfg, sources: {},
      manualDischarges: store.get('pumping.manualDischarges') || {} };
    for (var r = 0; r < SOURCE_ROLES.length; r++) {
      var role = SOURCE_ROLES[r], source = sources[role];
      if (!source) continue;
      try {
        var bytes = S.base64ToBytes(source.b64);
        /* the crew is handed a Word field sheet as often as the workbook;
         * refusing it is how readings get retyped, and retyping is where the
         * transcription errors come from */
        input.sources[role] = role === 'pumping' && /\.docx$/i.test(source.name || '')
          ? { name: source.name, test: await C.readPumpingDocx(bytes, source.name) }
          : { name: source.name, sheets: await S.readXlsx(bytes) };
      } catch (e) {
        notices.push([role, SOURCE_LABELS[role] + ': ' + e.message, 'error']);
      }
      if (seq !== recomputeSeq) return;
    }

    var next;
    try {
      next = await engine.recompute(input);
    } catch (e2) {
      if (engine.isCancelled(e2)) return;
      throw e2;
    }
    if (seq !== recomputeSeq) return;
    if (takeSheets(next)) {
      await recomputeInner(seq);
      return;
    }

    next.analysis = null;
    next.analysisNote = null;
    if (next.test) {
      var outcome = await analyseTest(next.test, cfg);
      if (seq !== recomputeSeq) return;
      next.test = outcome.test;
      next.analysis = outcome.analysis;
      next.analysisNote = outcome.note;
      if (outcome.error) {
        notices.push(['pumping', 'Pumping sheet: ' + outcome.error.message, 'error']);
      }
    }

    derived.soundings = next.soundings;
    if (next.skippedVesSheets) derived.skippedVesSheets = next.skippedVesSheets;
    var inverting = adoptInversions(cfg);
    derived.log = next.log;
    takeHole();
    derived.test = next.test;
    takeTest();
    derived.analysis = next.analysis;
    derived.analysisNote = next.analysisNote;
    derived.sample = next.sample;
    derived.assessment = next.assessment;
    notices = notices.concat(next.notices);
    SOURCE_ROLES.forEach(function (role) {
      notices.forEach(function (n) { if (n[0] === role) S.toast(n[1], n[2]); });
    });

    takeSite();
    adoptSiteMetadata();
    /* the top of the page names the project by them */
    renderChrome();
    rebuildDesign();
    rebuildCosting();
    takeRecords();
    /* the soundings the cache could not answer, inverted without holding up
     * the page, which is drawn again once they are in */
    if (inverting) inverting().then(refresh);
  }

  var ANALYSIS_STOPPED = 'the analysis was stopped before it finished.';

  /* The pumping analysis, shown in the work bar while it runs. Resolves to
   * the test and its analysis, or to the test with no analysis and a note
   * saying why: stopped, or the error the analysis gave (also returned, so
   * it can be announced). Never rejects. */
  async function analyseTest(test, cfg) {
    var job = workBegin('pumping', 'Analysing the pumping test');
    try {
      var analysis = await engine.analysePumping(test, cfg, {
        onProgress: function (fraction, stage) { workProgress(job, fraction, stage); },
      });
      /* the analysis holds its own copy of the test; that copy is the test */
      return { test: analysis.test, analysis: analysis, note: null, error: null };
    } catch (e) {
      var stopped = engine.isCancelled(e);
      return { test: test, analysis: null, note: stopped ? ANALYSIS_STOPPED : e.message,
        error: stopped ? null : e };
    } finally {
      workEnd(job);
    }
  }

  /* Analyse the loaded test again without re-reading any sheet: the Pumping
   * test page's answer to an analysis that was stopped. */
  async function reanalyseTest() {
    var seq = recomputeSeq, test = derived.test;
    if (!test) return;
    engine.cancel('analysePumping');
    var outcome = await analyseTest(test, config());
    /* a recompute since has replaced the test this analysed */
    if (seq !== recomputeSeq || derived.test !== test) return;
    derived.test = outcome.test;
    derived.analysis = outcome.analysis;
    derived.analysisNote = outcome.note;
    if (outcome.error) S.toast('Pumping sheet: ' + outcome.error.message, 'error');
    rebuildDesign();
    rebuildCosting();
  }

  function filled(value) { return value !== '' && value !== null && value !== undefined; }

  /* The first sheet that carries a header block seeds the project metadata,
   * and later sheets only fill blanks - a typo in one sheet must not overwrite
   * a value the analyst has already corrected.
   *
   * Once a second hole has been in hand, a test or a sample in its box may be
   * the first one's. It then fills a blank only where it names this hole. */
  function adoptSiteMetadata() {
    var site = Object.assign({}, store.get('site')), held = store.get('siteOf') || {};
    var several = severalHoles();
    var sheets = [derived.log, derived.test, derived.sample].concat(derived.soundings || [])
      .filter(function (sheet) {
        return sheet && sheet.site && (!several || sheet === derived.log || sameHole(sheet, held.log));
      });
    var changed = false;
    sheets.forEach(function (sheet) {
      Object.keys(site).forEach(function (key) {
        if (!filled(site[key]) && filled(sheet.site[key])) { site[key] = sheet.site[key]; changed = true; }
      });
    });
    if (changed) store.set('site', site);
    if (!derived.log || store.get('hole') !== held.hole) return;
    /* What the sheets of this hole say, to tell from it later what was typed.
     * It is kept as they say it, whatever stands in the box now, so that a
     * project opened again is the one that was saved. */
    var given = {};
    Object.keys(site).forEach(function (key) {
      var said = sheets.map(function (sheet) { return sheet.site[key]; }).filter(filled);
      if (said.length) given[key] = said;
    });
    store.set('siteOf', Object.assign({ others: {} }, held, { given: given }));
  }

  function severalHoles() {
    return Object.keys((store.get('siteOf') || {}).others || {}).length > 0;
  }

  /* The site details of a sheet that names another hole than the one in hand,
   * or null. With one hole they are the project's, however it is spelt. */
  function placeOfAnother(sheet) {
    return severalHoles() && derived.log && sheet && sheet.site && sheet.site.community &&
      !sameHole(sheet, derived.log) ? Object.assign({}, blankState().site, sheet.site) : null;
  }

  /* The pumping test and the water sample go with the hole they name, before
   * anything is worked out from what was `read`: a second borehole's reports
   * gave the first one's yield, water level and verdict on its water as its
   * own. A sheet that does not name the last hole, by community and reference,
   * stays in its box. The first hole gets its own back with its log, into a
   * box that is empty. True where a box changed. */
  function takeSheets(read) {
    var held = store.get('siteOf') || {}, log = read.log;
    if (!log || !held.log || C.holeKey(log) === C.holeKey({ site: {} }) || sameHole(held.log, log)) return false;
    var name = function (hole) {
      return S.normaliseKey(hole.borehole_ref) + ' ' + S.normaliseKey((hole.site || {}).community);
    };
    var sources = Object.assign({}, store.get('sources')), away = Object.assign({}, held.sheets);
    var left = {}, own = away[name(log)] || {}, back = {}, moved = false;
    [['pumping', read.test], ['quality', read.sample]].forEach(function (pair) {
      var role = pair[0], sheet = pair[1];
      if (sources[role] && sheet && sameHole(sheet, held.log)) {
        left[role] = sources[role];
        delete sources[role];
        moved = true;
      }
      if (!sources[role] && own[role]) {
        sources[role] = own[role];
        moved = true;
      } else if (own[role]) back[role] = own[role];
    });
    if (!moved) return false;
    if (Object.keys(left).length) away[name(held.log)] = Object.assign({}, away[name(held.log)], left);
    if (Object.keys(back).length) away[name(log)] = back; else delete away[name(log)];
    store.set('siteOf', Object.assign({}, held, { sheets: away }));
    store.set('sources', sources);
    if (Object.keys(left).length) {
      S.toast((left.pumping && left.quality ? 'The pumping test and the water sample are'
        : left.pumping ? 'The pumping test is' : 'The water sample is') + ' of ' + held.log.borehole_ref +
        ' at ' + held.log.site.community + ', and will be back with its drilling log.', 'warn');
    }
    return true;
  }

  /* By name: one community and one reference, both written. */
  function sameHole(a, b) {
    var ref = S.normaliseKey(a.borehole_ref);
    return !!ref && ref === S.normaliseKey(b.borehole_ref) &&
      S.normaliseKey((a.site || {}).community) === S.normaliseKey((b.site || {}).community);
  }

  /* The site details that are one hole's own, and those it shares with its
   * village. The others say whose project it is. */
  var OF_THE_HOLE = ['easting', 'northing', 'utm_zone', 'elevation_m', 'date'];
  var OF_THE_VILLAGE = ['community', 'chiefdom', 'district'];
  /* What else is typed or photographed at one hole: the supervisor's answers
   * with their evidence, the photographs in its reports, the details of its
   * handover and the swing of its water table. */
  var AT_THE_HOLE = ['supervision', 'photos', 'handover', 'seasonal'];

  /* The site details go with the hole, as its design does (takeHole): under
   * another hole's log the reports went on naming the last one's village and
   * mapping its position. What the last hole's sheets gave goes, and what was
   * typed of where it is; what was typed of the project stays where the new
   * log says nothing of it. So do the names of those who had its reports
   * issued with something outstanding: they stand for that hole. And so does
   * what was typed and photographed at it (takeTyped). The last hole gets its
   * own back with its log. A log that is taken out, or a file with
   * nothing of a hole in it, changes nothing here, and the same hole's log
   * corrected leaves what was typed. */
  function takeSite() {
    var log = derived.log, hole = store.get('hole');
    if (!log || !hole || hole === C.holeKey({ site: {} })) return;
    var held = store.get('siteOf') || {}, others = Object.assign({}, held.others);
    if (held.hole && held.hole !== hole) {
      var site = store.get('site'), given = held.given || {}, blank = blankState().site;
      var corrected = sameHole(held.log, log), waived = store.get('overrides') || {}, last = {};
      AT_THE_HOLE.forEach(function (key) { last[key] = store.get(key); });
      if (!corrected) others[held.hole] = Object.assign({ site: site, overrides: waived }, last);
      var known = keyAmong(others, log);
      var own = Object.prototype.hasOwnProperty.call(others, known) ? others[known] : {};
      delete others[known];
      var next = own.site || Object.assign({}, site);
      var says = log.site || {}, village = S.normaliseKey(site.community) === S.normaliseKey(says.community);
      if (!own.site) Object.keys(site).forEach(function (key) {
        var typed = filled(site[key]) && (given[key] || []).indexOf(site[key]) < 0;
        var stays = corrected ? typed
          : OF_THE_VILLAGE.indexOf(key) >= 0 ? village && (typed || !filled(says[key]))
            : OF_THE_HOLE.indexOf(key) < 0 && typed && !filled(says[key]);
        if (!stays) next[key] = blank[key] === undefined ? null : blank[key];
      });
      store.set('site', next);
      if (!corrected) {
        /* the survey is of no one hole */
        waived = Object.assign({}, waived);
        C.BOREHOLE_KINDS.forEach(function (kind) { if (kind !== 'geophysical') delete waived[kind]; });
        store.set('overrides', Object.assign({}, own.overrides, waived));
        var away = Object.keys(site).some(function (key) {
          return filled(site[key]) && site[key] !== next[key] && site[key] !== blank[key] &&
            (given[key] || []).indexOf(site[key]) < 0;
        });
        /* out of sight, and not lost */
        if (takeTyped(own, last, village) || away) {
          S.toast('What was typed and photographed for the last borehole (' + held.hole.split('; ').join(', ') +
            ') is put away, and will be back with its drilling log.', 'warn');
        }
      }
    }
    store.set('siteOf', { hole: hole, others: others, given: held.given || {}, sheets: held.sheets || {},
      log: { borehole_ref: log.borehole_ref, site: { community: (log.site || {}).community } } });
  }

  /* Whether anything is typed, ticked or photographed in what is kept so. */
  function anyTyped(value) {
    if (!value || typeof value !== 'object') return filled(value) && value !== false;
    return Object.keys(value).some(function (key) { return anyTyped(value[key]); });
  }

  /* What was typed or photographed at the hole now in hand, or nothing yet.
   * The next hole's handover report named the last one's committee, and its
   * supervision record had the last one's answers and photographs. A committee
   * is its village's, and stays for another hole there. The photographs of the
   * survey are of no one hole, and the identifier on the plate goes with the
   * asset record (takeRecords). True where something of the last hole went. */
  function takeTyped(own, last, village) {
    var blank = blankState(), handover = last.handover || {};
    return AT_THE_HOLE.filter(function (key) {
      var next = Object.assign({}, own[key] || blank[key]);
      if (key === 'handover') {
        if (!own.handover && village) {
          next.committee = handover.committee || [];
          next.language = handover.language || '';
        }
        next.assetId = handover.assetId || '';
      }
      if (key === 'photos' && (last.photos || {}).geophysical) next.geophysical = last.photos.geophysical;
      store.set(key, next);
      return Object.keys(last[key] || {}).some(function (part) {
        return last[key][part] !== next[part] && anyTyped(last[key][part]);
      });
    }).length > 0;
  }

  /* The key the things of the log's hole are kept under: its own, or that of
   * another version of its log, which gives the same community and the same
   * reference. This is key_among in depth_spine/kept.py. */
  function keyAmong(kept, log) {
    var hole = C.holeKey(log), community = (log.site || {}).community, start;
    if (Object.prototype.hasOwnProperty.call(kept, hole) || !community || !log.borehole_ref) return hole;
    start = (community + '; ' + log.borehole_ref + '; ').toLowerCase();
    return Object.keys(kept).filter(function (key) {
      return (key + '; ').toLowerCase().indexOf(start) === 0;
    })[0] || hole;
  }

  /* The one pump intake depth every document prints (C.pumpIntakeDepth):
   * the deeper of the yield recommendation's and the seasonal projection's,
   * as [depth, why]. The design was fed the yield's depth alone, so the
   * drawing and the completion report gave one depth and the pumping report,
   * built with the seasonal projection, another (hydraulics-6). */
  function recommendedIntake() {
    if (!derived.analysis || !derived.analysis.yield_recommendation) return [null, ''];
    return C.pumpIntakeDepth(derived.analysis, currentSeasonal(derived.analysis));
  }

  function rebuildDesign() {
    derived.design = null;
    /* why there is none, in the engine's words, for the pages that ask */
    derived.designNote = '';
    var cfg = config();
    var interp = bestInterpretation();
    var swl = derived.test ? derived.test.static_water_level_m : null;
    var custom = store.get('design') || {};
    /* a depth that is typed is the depth, 0 included: the box went on showing
     * 0 while the hole was designed at the log's 70 m */
    var totalDepth = S.isNum(custom.totalDepth) ? custom.totalDepth
      : (derived.log && derived.log.total_depth_m) || (interp && interp.max_drilling_depth_m);
    if (!S.isNum(totalDepth)) return;
    var rec = derived.analysis ? derived.analysis.yield_recommendation : null;
    var advised = recommendedIntake()[0], intake = S.isNum(custom.pumpIntake) ? custom.pumpIntake : advised;
    try {
      derived.design = C.designBorehole({
        log: derived.log, interpretation: interp,
        staticWaterLevelM: swl === undefined ? null : swl,
        pumpIntakeM: intake,
        pumpIntakeBy: intake !== advised ? 'analyst'
          : (rec && advised !== rec.pump_installation_depth_m ? 'seasonal' : ''),
        /* the shallowest intake the test supports, whoever chose the depth:
         * the design moves an intake up out of a screen only as far as that */
        pumpIntakeFloorM: rec
          ? C.pumpIntakeFloor(rec, cfg.pumping.pump_submergence_min_m) : null,
        rules: cfg.design, totalDepthM: totalDepth,
        screensM: custom.screens && custom.screens.length ? custom.screens : null,
        /* the rising main follows the Water quality page's sample */
        quality: derived.assessment || null,
      });
    } catch (e) {
      derived.designNote = e.message;
      S.toast('Borehole design: ' + e.message, 'warn');
    }
  }

  /* The analyst changes the design: its depth, its intake or its screens. The
   * drawing and the bill follow, and the signatures on the design and on the
   * price go: a signature has to belong to the numbers that were in front of
   * the person at the time. */
  function setDesign(change) {
    store.set('design', Object.assign({}, store.get('design'), change));
    var ledger = Object.assign({}, spineLedger());
    delete ledger.design; delete ledger.costing;
    store.set('spine.ledger', ledger);
    rebuildDesign(); rebuildCosting();
  }

  /* Make the hole of the log just read the one in hand. What the analyst set
   * for the last one (the depth, the intake and the screens, the signatures,
   * the overburden typed for its price) is put away under that hole's key,
   * and what was set for this one comes back if it was in hand before. Every
   * way a log can come or go (the file box and its Remove, the drilling
   * co-pilot, a project, the session restored) is read by a recompute, which
   * calls this: one hole's screens and signatures never pass to another's
   * log, and a wrong file destroys nothing. What was typed before there was
   * a log is a plan's, and gives way to the log in the same way. */
  function takeHole() {
    var hole = C.holeKey(derived.log), last = store.get('hole', null);
    if (hole === last) return;
    store.set('hole', hole);
    /* null in a session or a project file from before this was recorded:
     * what is set there belongs to the log that came with it */
    if (last === null) return;
    var holes = Object.assign({}, store.get('holes'));
    holes[last] = { design: store.get('design'), ledger: spineLedger(),
      overburden_m: store.get('costing.overburden_m') };
    var own = Object.prototype.hasOwnProperty.call(holes, hole) ? holes[hole] : {};
    delete holes[hole];
    store.set('holes', holes);
    store.set('design', Object.assign(blankState().design, own.design));
    store.set('spine.ledger', own.ledger || {});
    store.set('costing.overburden_m', S.isNum(own.overburden_m) ? own.overburden_m : null);
  }

  /* The discharges typed on the Pumping test page are kept by the test they
   * were typed for (C.testKey), so that another borehole's sheet is analysed at
   * its own. A project from before that has them by step alone: they are those
   * of the test it came with. */
  function takeTest() {
    var typed = store.get('pumping.manualDischarges') || {}, held = {}, loose = {};
    Object.keys(typed).forEach(function (key) {
      (typed[key] && typeof typed[key] === 'object' ? held : loose)[key] = typed[key];
    });
    if (!derived.test || !Object.keys(loose).length) return;
    held[C.testKey(derived.test)] = loose;
    store.set('pumping.manualDischarges', held);
  }

  function typeDischarge(test, step, value) {
    var typed = Object.assign({}, store.get('pumping.manualDischarges')), key = C.testKey(test);
    var own = Object.assign({}, typed[key]);
    own[step] = value;
    typed[key] = own;
    store.set('pumping.manualDischarges', typed);
  }

  /* The rate catalogue with the analyst's edits applied. Used by the Costing
   * page and by the Depth Spine, which signs off the number it shows. */
  function costingRates() {
    var overrides = store.get('costing.rateOverrides') || {};
    return C.loadRates().map(function (rate) {
      var override = overrides[rate.code];
      /* an edited rate keeps its relative spread, so the cost distribution
       * is drawn around the rate typed; nobody is paid for work done to them */
      return override === undefined || override === null || override === '' || Number(override) < 0
        ? rate : C.rateWithLikely(rate, Number(override));
    });
  }

  /* The least each box of the Costing page can hold, as on the desktop app's
   * page, and those that count whole things. */
  var COST_LEAST = { mobilisation_km: 0, wq_samples: 0, handpumps: 0, overheads: 0, margin: 0,
    contingency: 0, vat: 0, programme_n: 1, success_rate: 1, inter_site_km: 0 };
  var COST_COUNTS = ['wq_samples', 'handpumps', 'programme_n'];

  /* What the Costing page's boxes hold, for every page that prices the hole.
   * A box that was emptied counts as none of it, and an exchange or a success
   * rate as the toolkit's own. An empty box was no number at all: the bill had
   * no handpump where the Depth Spine, whose price is the one signed, had one,
   * and a bill with no figure for its overheads could be neither signed nor
   * awarded. Half a borehole stopped the page the same way, and a number below
   * none took money off the price. */
  function costingTyped() {
    var costing = Object.assign({}, store.get('costing')), start = blankState().costing;
    if (!S.isNum(costing.success_rate)) costing.success_rate = start.success_rate;
    Object.keys(COST_LEAST).forEach(function (key) {
      var value = S.isNum(costing[key]) ? costing[key] : 0;
      costing[key] = Math.max(COST_COUNTS.indexOf(key) < 0 ? value : Math.round(value), COST_LEAST[key]);
    });
    costing.success_rate = Math.min(costing.success_rate, 100);
    if (!(costing.exchange > 0)) costing.exchange = start.exchange;
    return costing;
  }

  function costingOptions() {
    var costing = costingTyped();
    return {
      overheadsPercent: costing.overheads, marginPercent: costing.margin,
      contingencyPercent: costing.contingency, vatPercent: costing.vat,
      exchangeRate: costing.exchange,
    };
  }

  /* the least and the greatest depth a borehole is priced for with no design */
  var COST_DEPTH_M = [1, C.MAX_TOTAL_DEPTH_M];

  function rebuildCosting() {
    derived.estimate = null; derived.programme = null;
    derived.costInputs = null; derived.costRates = null;
    derived.costNote = '';
    var costing = costingTyped();
    var inputs;
    if (derived.design) {
      inputs = C.inputsFromDesign(derived.design, {
        mobilisationDistanceKm: costing.mobilisation_km,
        overburdenM: overburdenFromData(),
      });
    } else if (S.isNum(costing.total_depth_m)) {
      if (costing.total_depth_m < COST_DEPTH_M[0] || costing.total_depth_m > COST_DEPTH_M[1]) {
        derived.costNote = C.phrase('costing.depth_outside',
          { depth: costing.total_depth_m, low: COST_DEPTH_M[0], high: COST_DEPTH_M[1] });
        return;
      }
      /* no drawing yet: the diameters and the seal come from the rules the
       * Settings page holds, not from the engine's own defaults */
      var rules = config().design;
      /* with no drawing the rising main still follows the water, priced
       * over the whole depth (the estimate says so) since no intake is drawn */
      var choice = C.risingMainChoice(derived.assessment || null, rules);
      inputs = C.costingInputs({
        total_depth_m: costing.total_depth_m,
        overburden_m: costing.overburden_m > 0 ? costing.overburden_m : null,
        mobilisation_distance_km: costing.mobilisation_km,
        borehole_diameter_in: rules.borehole_diameter_in,
        casing_diameter_in: rules.casing_diameter_in,
        sanitary_seal_m: rules.sanitary_seal_depth_m,
        rising_main_material: choice.upgraded ? choice.material : '',
      });
    } else {
      return;
    }
    inputs.wq_samples = costing.wq_samples;
    inputs.handpumps = costing.handpumps;

    var rates = costingRates();
    try {
      derived.estimate = C.estimateBoreholeCost(inputs, rates, costingOptions());
      /* what the cost distribution samples from, beside the estimate */
      derived.costInputs = inputs; derived.costRates = rates;
      if (costing.programme_n > 1) {
        derived.programme = C.estimateProgrammeCost(inputs, costing.programme_n,
          Object.assign({
            rates: rates, successRatePercent: costing.success_rate,
            interSiteDistanceKm: costing.inter_site_km,
          }, costingOptions()));
      }
    } catch (e) {
      S.toast('Cost estimate: ' + e.message, 'warn');
    }
  }

  /* The overburden the cost model wants, and the sentence saying where it
   * came from: the engine's overburdenBasis over this project's log and its
   * first-ranked sounding, as the Streamlit app asks it. */
  function overburdenFromBasis() {
    return C.overburdenBasis(derived.log || null, bestInterpretation(),
      derived.design ? derived.design.total_depth_m : null);
  }

  /* The thickness typed on the Costing page, else what the project's data
   * gives; null leaves it to the rule of thumb. */
  function overburdenFromData() {
    var typed = store.get('costing.overburden_m');
    if (typed > 0) return typed;
    var basis = overburdenFromBasis();
    return basis ? basis.depth : null;
  }

  function bestInterpretation() {
    if (!derived.interpretations || !derived.interpretations.length) return null;
    var ranked = derived.interpretations.slice().sort(function (a, b) {
      return (a.rank || 99) - (b.rank || 99);
    });
    return ranked[0];
  }

  /* --------------------------------------------------------------- project IO */

  /* A headline summary of the project, saved beside the state so a portfolio
   * can be built from many project files without recomputing each one. The
   * same keys the Streamlit app writes, so the two file formats meet on the
   * Portfolio page. */
  function projectSummary() {
    var site = store.get('site') || {};
    var summary = {
      community: site.community, district: site.district,
      chiefdom: site.chiefdom, easting: site.easting,
      northing: site.northing, utm_zone: site.utm_zone,
    };
    if (derived.log) {
      if (derived.log.status) summary.status = derived.log.status;
      if (derived.log.total_depth_m) summary.total_depth_m = derived.log.total_depth_m;
    }
    var rec = derived.analysis ? derived.analysis.yield_recommendation : null;
    if (rec && rec.safe_yield_m3_per_h) {
      summary.safe_yield_m3_per_h = rec.safe_yield_m3_per_h;
    }
    if (derived.assessment) {
      /* The full five-state verdict. The old three states folded a national
       * standard failure into "aesthetic" and had no way to say "we cannot
       * tell", so a breached or unevaluable supply read as merely a matter of
       * taste. The schema marker lets a reader tell a new file from an old
       * one and translate the old vocabulary safely. */
      summary.water_verdict = derived.assessment.verdict_state;
      summary.verdict_schema = C.VERDICT_SCHEMA;
    }
    if (derived.estimate) summary.cost_per_meter_usd = derived.estimate.cost_per_meter_usd;
    if (derived.interpretations && derived.interpretations.length && !summary.status) {
      summary.status = 'sited';
    }
    Object.keys(summary).forEach(function (key) {
      var value = summary[key];
      if (value === null || value === undefined || value === '') delete summary[key];
    });
    return summary;
  }

  function projectPayload() {
    /* A project file is meant to be mailed to a colleague, so the API key
     * never goes in it: a credential that travels with the fieldwork is a
     * credential that leaks. It is not in the store at all any more, and this
     * scrub stays as a second line of defence against a stale field. */
    var state = Object.assign({}, store.state);
    state.extraction = Object.assign({}, state.extraction || {});
    delete state.extraction.apiKey;
    /* the asset record goes out with the rising main the design now
     * specifies, as the registry page shows it (PLAN.md step 7.3) */
    if (state.asset) {
      var record = C.assetFromDict(state.asset);
      if (record) {
        state.asset = C.assetWithRisingMain(record, derived.design ? derived.design.rising_main
          : null);
      }
    }
    /* the ledger goes at the top of the file, where the Python app writes
     * and reads it, and not twice, with the borehole's outcome as the
     * project now holds it: a corrected log corrects it */
    var ledger = currentLedger();
    delete state.ledger;
    /* the issue records likewise (PLAN.md step 8.1) */
    var issued = C.cleanIssueRecords(state.issued);
    delete state.issued;
    /* the calibration set in force belongs to this browser, not the project,
     * and so do the reports waiting on it */
    delete state.calibration;
    delete state.reports;
    /** @type {Record<string, *>} */
    var payload = {
      format: 'groundwater-toolkit-project',
      schema: C.PROJECT_SCHEMA,
      saved: new Date().toISOString(),
      summary: projectSummary(),
      ledger: ledger,
      issued: issued,
    };
    /* what the project records of its contractor's work, for the Portfolio
     * page's contractor scorecards (PLAN.md step 6.3), at the top of the
     * file where the Python app writes and reads it too; only where there
     * is something in it, as a key an older toolkit ignores */
    var works = currentWorks();
    if (works) payload.works = works;
    payload.state = state;
    return payload;
  }

  function saveProject() {
    var name = S.slug(siteLabel()) + '.gwt.json';
    S.download(name, JSON.stringify(projectPayload(), null, 1), 'application/json');
    S.toast('Project saved as ' + name, 'ok');
  }

  /* A project saved before the checklists carried stable ids keys its
   * answers by position. Carry them onto the questions they answered so a
   * row inserted in the CSV never moves anybody's ticks.
   *
   * The decisions signed on the Depth Spine are held to what a decision
   * needs, the one kept with a contract too. An empty name in an older file
   * is one that was never typed. */
  function migrateLoadedState(state) {
    var sup = state && state.supervision;
    if (sup && sup.responses && typeof sup.responses === 'object') {
      sup.responses = C.migrateChecklistResponses(sup.responses);
    }
    var spine = state && state.spine;
    if (spine) {
      var ledger = {};
      SPINE_STAGES.forEach(function (stage) {
        var record = C.cleanDecision(stage[0], (spine.ledger || {})[stage[0]]);
        if (record) ledger[stage[0]] = record;
      });
      state.spine = Object.assign({}, spine, { ledger: ledger, signatory: spine.signatory || null });
    }
    var awarded = state && state.procurement;
    if (awarded && awarded.decision) awarded.decision = C.cleanDecision('costing', awarded.decision);
    return state;
  }

  /* A field test in progress lives in the session - the pumping test
   * co-pilot's under pumpCopilot, the VES co-pilot's under vesCopilot, the
   * drilling log co-pilot's under drillCopilot - and opening a project or a
   * sample must not be what ends it: readings taken at the well, the peg or
   * the rig cannot be taken again once the crew has packed up. The one on this device is carried into the project opened, even over
   * one the project file brings, since the file is still on disk and the
   * test here is not. Only "Reset everything" clears it.
   *
   * The calibration set in force (PLAN.md step 5.3) belongs to this browser
   * too, and stays in force for every project or sample opened. A project
   * file never brings one: a set is put in force only on the Portfolio
   * page, where a named person adopts it. So do the reports waiting on this
   * phone (PLAN.md step 7.1), which name boreholes of any project: a project
   * file neither carries nor brings them. */
  var FIELD_SESSIONS = ['pumpCopilot', 'vesCopilot', 'drillCopilot'];

  function keepBrowserState(next) {
    FIELD_SESSIONS.forEach(function (key) {
      if (store.state[key]) next[key] = store.state[key];
    });
    next.calibration = store.state.calibration || null;
    next.reports = store.state.reports || { queue: [], held: [] };
    return next;
  }

  async function openProject() {
    var file = await S.pickFile('.json,.gwt,application/json');
    if (!file) return;
    try {
      await loadProject(await S.readFile(file, 'text'));
    } catch (e) {
      S.toast('That file is not a Groundwater Toolkit project: ' + e.message, 'error');
    }
  }

  /* A project file's text, made the working session. The file's inversion
   * cache comes in with the rest of its state, so a survey saved after it
   * was inverted opens with its models and inverts nothing; a file saved
   * before the cache existed, or by the other app, inverts as it always
   * did. Resolves once any inversion it needed is in. */
  async function loadProject(text) {
    var payload = JSON.parse(text);
    var state = payload && (payload.state || payload);
    /* Every project has its site details. Any other JSON file, a map's or a
     * list of reports, opened as an empty project in the place of the one in
     * hand. */
    if (!state || !state.site || typeof state.site !== 'object') {
      throw new Error('there are no site details in it. The project in hand is as it was.');
    }
    var schema = payload.state ? C.payloadSchema(payload) : 1;
    /* a file of a later schema says so instead of half-loading in silence */
    var newer = schema > C.PROJECT_SCHEMA;
    /* the ledger is at the file's top level; a bare state carries its own */
    state.ledger = C.cleanLedger(payload.state ? C.migratePayload(payload).ledger : state.ledger);
    /* and so are the issue records (PLAN.md step 8.1) */
    state.issued = C.cleanIssueRecords(payload.state ? C.migratePayload(payload).issued : state.issued);
    /* A hand-edited or old-build project file can carry a key; it must
     * never be adopted into this session's storage. The key held for this
     * tab is untouched - it belongs to this browser, not to the file. */
    if (state.extraction) delete state.extraction.apiKey;
    stopInversionsForNewProject();
    forgetTerrain();
    store.replace(keepBrowserState(migrateLoadedState(
      Object.assign(blankState(), { hole: null }, state))));
    applyTheme();
    inversionsStopped = false;
    /* any inversion still needed is started in here, before the page is
     * drawn, so the page says it is running */
    await recompute();
    renderChrome();
    render();
    S.toast(newer ? 'Project loaded. This file was saved in project format ' + schema +
      '; this app reads format ' + C.PROJECT_SCHEMA + '. What it does not recognise is not ' +
      'restored.' : 'Project loaded.', newer ? 'warn' : 'ok');
    await inversionsSettled();
  }

  /* Resolves to whether the sample was loaded, so that a caller that goes
   * on to open one of its pages does not open that page of something else. */
  async function loadSample(key) {
    var sample = (GWT.data.samples || {})[key];
    if (!sample) return false;
    /* the workbooks themselves are a bundle of their own, fetched the first
     * time a sample is opened */
    try {
      if (!GWT.hasBundle('samples')) await GWT.load('samples');
    } catch (e) {
      S.toast('Could not open the sample: ' + e.message, 'error');
      return false;
    }
    var fresh = blankState();
    fresh.nav = store.get('nav');
    fresh.theme = store.get('theme', 'auto');
    Object.keys(sample.site || {}).forEach(function (k) {
      fresh.site[k] = sample.site[k];
    });
    /* Each source records the bundled file it came from. The certification
     * gate reads it, so every report this project produces says on its own
     * cover that it describes a worked example; it is saved with the project,
     * so reopening one does not quietly turn it into somebody's field work;
     * and an upload replaces the whole source object, so dropping real data
     * on a role clears the marker for that role and nothing else. */
    fresh.sources = {};
    Object.keys(sample.files).forEach(function (role) {
      fresh.sources[role] = {
        name: sample.files[role].name, b64: sample.files[role].b64,
        sample: sample.files[role].path || sample.files[role].name,
      };
    });
    stopInversionsForNewProject();
    forgetTerrain();
    store.replace(keepBrowserState(fresh));
    inversionsStopped = false;
    await recompute();
    renderChrome();
    render();
    S.toast('Loaded ' + sample.label + '.', 'ok');
    await inversionsSettled();
    return true;
  }

  /* --------------------------------------------------------------- uploading */

  /* Whether the sheet of a box could be read. One that could not has said why,
   * and was announced as loaded all the same. */
  function sheetRead(role) {
    return role === 'ves' ? !!(derived.soundings || []).length
      : !!derived[{ drilling: 'log', pumping: 'test', quality: 'sample' }[role]];
  }

  function uploadZone(role, label, hint, accept) {
    var sources = store.get('sources') || {};
    var loaded = sources[role];
    var zone = el('div.upload-zone' + (loaded ? '.loaded' : ''), {
      tabindex: '0', role: 'button',
      onclick: function () { pick(); },
      onkeydown: function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
      },
    }, [
      el('strong', loaded ? loaded.name : label),
      el('span', loaded ? (sheetRead(role) || recomputeState.running ? 'Loaded' : 'Not read') +
        ' — click to replace' : (hint || 'Click or drop the file here')),
    ]);

    async function take(file) {
      if (!file) return;
      try {
        var buffer = await S.readFile(file);
        var bytes = new Uint8Array(buffer);
        store.set('sources.' + role, { name: file.name, b64: S.bytesToBase64(bytes) });
        if (role === 'ves') inversionsStopped = false;
        await S.withBusy($('#page-host'), 'Reading ' + file.name + '…', recompute);
        render();
        if (sheetRead(role)) S.toast(file.name + ' loaded.', 'ok');
        await inversionsSettled();
      } catch (e) {
        S.toast('Could not read ' + file.name + ': ' + e.message, 'error');
      }
    }
    function pick() { S.pickFile(accept || '.xlsx,.xls').then(take); }

    zone.addEventListener('dragover', function (e) {
      e.preventDefault(); zone.classList.add('over');
    });
    zone.addEventListener('dragleave', function () { zone.classList.remove('over'); });
    zone.addEventListener('drop', function (e) {
      e.preventDefault(); zone.classList.remove('over');
      take((e.dataTransfer.files || [])[0]);
    });
    /* loaded, the file is one row: its name, the way to replace it (the
     * zone itself) and Remove beside it */
    return el('div.upload' + (loaded ? '.upload-loaded' : ''), [
      zone,
      loaded ? el('div.btn-row.upload-actions', [
        button('Remove', async function () {
          store.remove('sources.' + role);
          await recompute();
          render();
        }, { variant: 'ghost' }),
      ]) : null,
    ]);
  }

  /* The VES inversion is the one expensive computation. It runs in the engine
   * worker a sounding at a time, with its progress in the work bar and a
   * button there to stop it, and the page stays live meanwhile.
   *
   * A newer run replaces an older one. A recompute replaces a run only when
   * the soundings it reads are not the ones the run is inverting; when they
   * are - a discharge typed on the Pumping test page while the survey is
   * still inverting - the run carries on and commits onto the new reading of
   * them. Only the latest run commits, and only onto its own soundings: an
   * older run's results are dropped rather than written over the newer
   * run's, and a stopped run leaves what was there before it.
   *
   * Every sounding's inversion, or the message it failed with, is kept in
   * the store's inversionCache as soon as it is in, under the SHA-256 of the
   * sounding's readings, the VES settings and the engine
   * (C.inversionCacheKey). The cache is saved with the project and mirrored
   * with the session. A recompute, and a run asked to reuse it, take a
   * sounding from it rather than inverting it again; Re-run inversion runs
   * every sounding, as it says. An entry that is not sound is not used
   * (C.inversionFromCache), and the sounding is inverted as if there were
   * none. */
  var inversionRun = 0;
  /* the latest run: {run, keys, soundings, running, promise} */
  var inversionTask = null;
  /* Cancel was pressed on an inversion: a recompute does not start it again
   * on its own until something else asks for one */
  var inversionsStopped = false;

  function inversionKeys(soundings, cfg) {
    return soundings.map(function (sounding) { return C.inversionCacheKey(sounding, cfg); });
  }

  function sameKeys(a, b) {
    return !!a && !!b && a.length === b.length && a.every(function (key, i) {
      return key !== null && key === b[i];
    });
  }

  /* The cache's answer for one sounding: {result} or {error}, or null. */
  function cachedInversion(key, sounding, cfg) {
    if (!key) return null;
    var cache = store.get('inversionCache') || {};
    return Object.prototype.hasOwnProperty.call(cache, key)
      ? C.inversionFromCache(cache[key], key, sounding, cfg) : null;
  }

  function rememberInversion(key, sounding, result, error) {
    var entry = C.inversionCacheEntry(key, sounding, result, error);
    if (!entry) return;
    var cache = Object.assign({}, store.get('inversionCache') || {});
    cache[key] = entry;
    store.set('inversionCache', cache);
  }

  /* Only the current soundings' entries are kept, so the cache and the file
   * it is saved in stay the size of the survey. */
  function pruneInversionCache(keys) {
    var cache = store.get('inversionCache') || {}, kept = {};
    keys.forEach(function (key) {
      if (key && Object.prototype.hasOwnProperty.call(cache, key)) kept[key] = cache[key];
    });
    if (Object.keys(kept).length !== Object.keys(cache).length) store.set('inversionCache', kept);
  }

  /* Put one run's outcomes, one per sounding, on show. */
  function commitInversions(soundings, outcomes, cfg) {
    var results = [], interpretations = [];
    soundings.forEach(function (sounding, i) {
      var outcome = outcomes[i];
      if (!outcome || !outcome.result) return;
      results.push(outcome.result);
      /* read by the edges the calibration set in force fitted for the
       * geology unit under the sounding, if any */
      interpretations.push(C.interpretModel(sounding, outcome.result.model,
        C.configForSounding(cfg, sounding)));
    });
    derived.inversions = results;
    derived.interpretations = interpretations;
    C.rankInterpretations(interpretations, store.get('ves.preferredOrder'), cfg.ves);
  }

  /* After a recompute has read the soundings: put the cache's inversions of
   * them on show, and say what is left to do. Returns a function that starts
   * the run the soundings still need, or null when there is none to start -
   * every sounding was in the cache, the run already under way is for these
   * very soundings, or Cancel was pressed and nothing has asked since. */
  function adoptInversions(cfg) {
    var soundings = derived.soundings;
    var task = inversionTask;
    var keys = soundings && soundings.length ? inversionKeys(soundings, cfg) : null;
    var carryOn = !!(keys && task && task.running && task.run === inversionRun &&
      sameKeys(task.keys, keys));
    if (carryOn) {
      task.soundings = soundings;
    } else {
      inversionRun += 1;
      engine.cancel('invert');
    }
    derived.inversions = null;
    derived.interpretations = null;
    if (!keys) {
      inversionTask = null;
      return null;
    }
    var outcomes = soundings.map(function (sounding, i) {
      return cachedInversion(keys[i], sounding, cfg);
    });
    if (outcomes.every(Boolean)) {
      commitInversions(soundings, outcomes, cfg);
      return null;
    }
    if (carryOn || inversionsStopped) return null;
    return function () { return runInversions({ reuse: true }); };
  }

  /* Invert the current soundings. With options.reuse, a sounding the cache
   * holds is taken from it and only the others are inverted. Always
   * resolves, once the run has committed, been replaced or been stopped. */
  function runInversions(options) {
    var reuse = !!(options && options.reuse);
    var run = ++inversionRun;
    inversionsStopped = false;
    engine.cancel('invert');
    var soundings = derived.soundings;
    if (!soundings || !soundings.length) {
      inversionTask = null;
      derived.inversions = null; derived.interpretations = null;
      return Promise.resolve();
    }
    var cfg = config();
    var task = inversionTask = { run: run, keys: inversionKeys(soundings, cfg),
      soundings: soundings, running: true, promise: null };
    task.promise = invertSoundings(task, cfg, reuse).finally(function () {
      task.running = false;
    });
    return task.promise;
  }

  async function invertSoundings(task, cfg, reuse) {
    var run = task.run, soundings = task.soundings, keys = task.keys;
    var outcomes = soundings.map(function (sounding, i) {
      return reuse ? cachedInversion(keys[i], sounding, cfg) : null;
    });
    var todo = [];
    outcomes.forEach(function (outcome, i) { if (!outcome) todo.push(i); });
    var n = todo.length;
    if (n) {
      var job = workBegin('invert', 'Inverting ' + n + ' ' + S.plural(n, 'sounding'));
      try {
        for (var t = 0; t < n; t++) {
          var i = todo[t], sounding = soundings[i];
          var which = sounding.sounding_id + (n > 1 ? ' (' + (t + 1) + ' of ' + n + ')' : '');
          workProgress(job, t / n, which);
          try {
            var result = await engine.invert(sounding, cfg, {
              onProgress: function (fraction, layers) {
                workProgress(job, (t + fraction) / n, which + ', ' + layers);
              },
            });
            if (run !== inversionRun) return;
            outcomes[i] = { result: result };
            rememberInversion(keys[i], sounding, result, null);
          } catch (e) {
            if (engine.isCancelled(e) || run !== inversionRun) return;
            outcomes[i] = { error: e.message };
            rememberInversion(keys[i], sounding, null, e.message);
            S.toast(sounding.sounding_id + ': ' + e.message, 'warn');
          }
        }
      } finally {
        workEnd(job);
      }
    }
    /* a recompute that read these same soundings again has handed the run
     * its reading of them; any other has replaced the run. One still reading
     * the sources has not yet said which: it may be about to show other
     * soundings, or another setting, so the run commits nothing and leaves
     * the recompute to take these results from the cache (adoptInversions). */
    if (run !== inversionRun || recomputeState.running ||
        derived.soundings !== task.soundings) return;
    commitInversions(task.soundings, outcomes, cfg);
    pruneInversionCache(keys);
    rebuildDesign();
    rebuildCosting();
  }

  /* Another project is about to replace the store. A run for the outgoing
   * one is stopped here rather than when the incoming one's soundings have
   * been read: until then it would still be the latest run, and whatever it
   * finished would be written into the incoming project's cache. */
  function stopInversionsForNewProject() {
    inversionRun += 1;
    engine.cancel('invert');
  }

  /* The inversion the page is waiting for, if any: resolves once it is done. */
  function inversionsSettled() {
    return inversionTask && inversionTask.running ? inversionTask.promise : Promise.resolve();
  }

  /* The VES page's buttons: start the run, draw the page as it now stands
   * (running), and draw it again with the models once they are in. Re-run
   * inversion runs every sounding again; Invert now, offered after a run was
   * stopped, takes what that run finished from the cache. */
  function invertAndShow(reuse) {
    var inverted = runInversions({ reuse: reuse });
    render();
    inverted.then(refresh);
  }

  /* The range of models (PLAN.md step 3.1), asked for with a button: a few
   * seconds a sounding in the engine worker, with its progress in the work
   * bar and Cancel there. A range belongs to the inversion it was sampled
   * around and the settings it was sampled with, so it is kept against the
   * inversion object itself and its settings beside it: a new inversion, or
   * a changed range setting, finds no range and the button is offered
   * again. It is not saved with the project. Unlike an inversion, a range
   * cannot be checked on the way back in by recomputing a misfit, so a
   * saved one would have to be taken on trust; it is sampled again instead. */
  var ranges = new WeakMap();
  var rangeRun = 0;

  function rangeFor(inversion) {
    var kept = inversion ? ranges.get(inversion) : null;
    if (!kept) return null;
    return JSON.stringify(kept.settings) === JSON.stringify(config().ves_range)
      ? kept.range : null;
  }

  async function sampleRanges() {
    var run = ++rangeRun;
    engine.cancel('sampleRange');
    var inversions = derived.inversions || [];
    var interpretations = derived.interpretations || [];
    var soundings = derived.soundings || [];
    var cfg = config();
    var n = inversions.length;
    if (!n) return;
    var job = workBegin('range', 'Sampling the range of models for ' + n + ' ' +
      S.plural(n, 'sounding'));
    render();
    try {
      for (var t = 0; t < n; t++) {
        /* A recompute while this runs replaces the inversions (or clears
         * them while it inverts afresh): the rest would be sampled around
         * inversions no longer on show, and the live lists are no longer
         * the ones these indices count through. */
        if (derived.inversions !== inversions) return;
        var inversion = inversions[t];
        var id = interpretations[t].sounding_id;
        var sounding = soundings.filter(function (s) { return s.sounding_id === id; })[0];
        if (!sounding) continue;
        var which = id + (n > 1 ? ' (' + (t + 1) + ' of ' + n + ')' : '');
        workProgress(job, t / n, which);
        try {
          /* the models read by the edges the sounding itself is read by */
          var range = await engine.sampleRange(sounding, inversion, C.configForSounding(cfg, sounding), {
            onProgress: function (fraction, label) {
              workProgress(job, (t + fraction) / n, which + ', ' + label);
            },
          });
          if (run !== rangeRun) return;
          ranges.set(inversion, { range: range, settings: cfg.ves_range });
        } catch (e) {
          if (engine.isCancelled(e) || run !== rangeRun) return;
          S.toast(id + ': ' + e.message, 'warn');
        }
      }
    } finally {
      /* what was sampled before a stop is shown too */
      workEnd(job);
      refresh();
    }
  }

  /* The chance of a working borehole at every point (PLAN.md step 3.3), with
   * the range sampled around each inversion where there is one, placed as
   * the report places it: the point's own position, else the site's. The
   * map layers it reads are loaded with every working page and report. */
  function surveyOdds() {
    var site = store.get('site') || {};
    return C.surveyOdds(derived.interpretations || [],
      (derived.inversions || []).map(rangeFor), Number(site.utm_zone) || null,
      C.sitePosition(site), config());
  }

  /* The survey's first-ranked point as the costing reads it: its odds and
   * its sampled range (null where none). By position, not id: two points can
   * share an id. */
  function firstPointSurvey() {
    if (!(derived.interpretations || []).length) return { odds: null, range: null };
    var first = C.assessSiting(derived.interpretations, config().ves)[0].index;
    return { odds: surveyOdds()[first] || null,
      range: rangeFor((derived.inversions || [])[first]) };
  }

  /* --- the ledger of predictions and outcomes (PLAN.md step 5.1) --------- */

  /* The project's ledger with the completion it holds attached to the point
   * it was drilled at; with none, the outcomes the ledger already has. */
  function currentLedger() {
    var cfg = config();
    /* the project's drilling contractor wins over the log's own, as the site
     * details win over every sheet's in the reports' headers */
    return C.attachOutcome(store.get('ledger'),
      C.completionOutcome(derived.log || null, derived.analysis || null, cfg,
        String((store.get('site') || {}).contractor || '')), cfg);
  }

  /* The project's works record (PLAN.md step 6.3): what it records of its
   * contractor's work, for the Portfolio page's contractor scorecards, or
   * null where it records nothing they read. Worked out again from the
   * project whenever it is saved, as the ledger's outcome is. */
  function currentWorks() {
    var cfg = config();
    var responses = store.get('supervision.responses') || {};
    /** @type {Record<string, string>} */
    var answers = {};
    Object.keys(responses).forEach(function (id) {
      var response = responses[id];
      if (response && typeof response.status === 'string') answers[id] = response.status;
    });
    var checks = store.get('supervision.checks') || {};
    var procurement = procurementState();
    return C.worksRecord(store.get('site') || {}, derived.log || null, derived.analysis || null,
      currentLedger(), answers, { logged_m: checks.loggedM, claimed_m: checks.claimedM },
      procurement.contract ? { lines: procurement.contract.lines, variations: procurement.variations,
        due: procurement.due || '' } : null, cfg);
  }

  /* The place a survey's points are recorded under: the project's community
   * and district, each the survey's own where the site details leave it
   * blank, and the survey's zone; and the project's field supervisor, the
   * survey team of a point whose own sheet names none. */
  function ledgerSite() {
    var project = store.get('site') || {};
    var survey = (((derived.soundings || [])[0]) || {}).site || {};
    return { community: project.community || survey.community || '',
      district: project.district || survey.district || '',
      utm_zone: survey.utm_zone || Number(project.utm_zone) || null,
      supervisor: String(project.supervisor || '') };
  }

  /* The field supervisor each point's own sheet names, found by its id as
   * the range sampler finds the sounding. */
  function surveyTeams(interps) {
    var soundings = derived.soundings || [];
    return interps.map(function (interp) {
      var sounding = soundings.filter(function (s) { return s.sounding_id === interp.sounding_id; })[0];
      return sounding && sounding.site ? String(sounding.site.supervisor || '') : '';
    });
  }

  /* Today, as the device's calendar has it. */
  function localDate() {
    var now = new Date();
    var two = function (n) { return (n < 10 ? '0' : '') + n; };
    return now.getFullYear() + '-' + two(now.getMonth() + 1) + '-' + two(now.getDate());
  }

  /* The survey's predictions written into the ledger, as recorded before
   * drilling unless the borehole has been drilled: the project holds a
   * drilling log or a pumping test (a test is run in a drilled hole), the
   * ledger holds an outcome already, or the point drilled has been chosen
   * (recordPredictions reads those two itself). The ids of the points whose
   * forecast was kept as it was made. */
  function recordSurveyPredictions() {
    var interps = derived.interpretations || [];
    if (!interps.length) return [];
    var cfg = config();
    var predictions = C.surveyPredictions(interps, (derived.inversions || []).map(rangeFor),
      surveyOdds(), ledgerSite(), cfg, surveyTeams(interps), C.assessSiting(interps, cfg.ves));
    var got = C.recordPredictions(currentLedger(), predictions, localDate(),
      !!derived.log || !!derived.analysis, (GWT.data || {}).version || '');
    store.set('ledger', got.ledger);
    return got.kept;
  }

  /* How the borehole was matched to the point it was drilled at. */
  var LEDGER_PAIRED = {
    chosen: 'chosen on this page',
    nearest: 'the nearest point recorded, {d} m from the log\'s position',
    only: 'the survey\'s only point',
  };

  function ledgerEntryLabel(entry) {
    return entry.point.sounding_id + ' (recorded ' + entry.recorded_on + ', ' +
      (entry.before_outcome ? 'before' : 'after') + ' drilling)';
  }

  function ledgerCard() {
    var ledger = currentLedger();
    var entries = ledger.entries;
    var body = [
      el('p.muted', C.phrase('ledger.page_intro')),
      el('div.btn-row', [button('Record the survey\'s predictions', function () {
        var n = (derived.interpretations || []).length;
        var kept = recordSurveyPredictions();
        S.toast('Recorded the predictions at ' + n + ' point(s).' + (kept.length
          ? ' ' + kept.length + ' point(s) kept the forecast recorded before drilling.' : ''), 'ok');
        render();
      })]),
    ];
    if (!entries.length) {
      body.push(el('p.muted', 'No prediction is recorded yet.'));
      return card('Predictions and outcomes', body);
    }
    body.push(field('Point drilled', S.selectInput(ledger.drilled || '',
      [{ value: '', label: 'Decide from the drilling log\'s position' }].concat(entries.map(
        function (entry) { return { value: entry.id, label: ledgerEntryLabel(entry) }; })),
      function (value) {
        store.set('ledger', Object.assign({}, store.get('ledger') || {}, { drilled: value || null }));
        render();
      }, { 'data-ledger-drilled': '' })));
    var drilled = entries.filter(function (entry) { return entry.outcome !== null; })[0];
    if (!derived.log && !drilled) {
      body.push(el('p.muted', 'No drilling log is loaded: the outcome is set beside the ' +
        'prediction once it is.'));
    } else if (!drilled) {
      body.push(el('div.callout.callout-warn', el('p', 'The borehole could not be matched to a ' +
        'point: its log has no position near a point recorded. Choose the point drilled above.')));
    } else {
      body.push(el('p', [el('strong', drilled.point.sounding_id), ' - ' +
        LEDGER_PAIRED[drilled.pairing.how].replace('{d}',
          C.fmtNum(drilled.pairing.distance_m || 0.0)) + '.']));
      body.push(S.table(C.entryHeader(), C.entryRows(drilled)));
    }
    body.push(S.table(['Point', 'Recorded', 'When', 'Drilled'], entries.map(function (entry) {
      return [entry.point.sounding_id, entry.recorded_on,
        entry.before_outcome ? 'Before drilling' : 'After drilling', entry.outcome ? 'Yes' : ''];
    })));
    return card('Predictions and outcomes', body);
  }

  /* The planning figure beside the bill of quantities (PLAN.md step 3.4):
   * the estimate's own inputs sampled, the depth drawn from the range at the
   * survey's first-ranked point and dry holes at its odds, and the programme
   * the same way at its typed rate. Kept with the estimate it belongs to and
   * sampled again only when the range, the odds or the programme change, so
   * a page drawn again does not sample it again. */
  var costSpreadsHeld = new WeakMap();

  function costSpreads() {
    var estimate = derived.estimate;
    if (!estimate || !derived.costInputs) return null;
    var survey = firstPointSurvey();
    var p = survey.odds ? survey.odds.probability : null;
    var held = costSpreadsHeld.get(estimate);
    if (held && held.range === survey.range && held.p === p &&
        held.programmeEstimate === derived.programme) {
      return held;
    }
    var cfg = config();
    var depth = C.depthSpread(survey.range, cfg);
    var costing = costingTyped();
    held = {
      range: survey.range, p: p, programmeEstimate: derived.programme,
      single: C.sampleCost(derived.costInputs, derived.costRates,
        Object.assign({}, costingOptions(), {
          depth: depth, successProbability: p === null ? 1.0 : p,
          oddsSource: survey.odds ? survey.odds.sounding_id : null, config: cfg,
        })),
      programme: derived.programme ? C.sampleProgrammeCost(derived.costInputs,
        costing.programme_n, Object.assign({}, costingOptions(), {
          rates: derived.costRates, successRatePercent: costing.success_rate,
          interSiteDistanceKm: costing.inter_site_km, depth: depth, config: cfg,
        })) : null,
    };
    costSpreadsHeld.set(estimate, held);
    return held;
  }

  /* What one more measurement at the survey's first-ranked point is worth
   * (PLAN.md step 3.5), priced from the cost distribution spread: one for
   * each kind, or none before a survey is inverted. The odds are every
   * point's, so the alternative to the first-ranked point is one of the
   * others. */
  function surveyMeasurements(spread) {
    if (!(derived.interpretations || []).length) return [];
    var ranking = C.assessSiting(derived.interpretations, config().ves)
      .map(function (s) { return s.index; });
    return C.measurementValues(surveyOdds(), ranking, spread.mean, spread.dry_mean);
  }

  /* What one more measurement is worth, on a page: the plan's sentence for
   * each kind, then its other sentences and decision table, what a
   * measurement could read, and the basis, as the reports print them. */
  function measurementNodes(values) {
    var nodes = [el('p.muted', C.phrase('measurement.lead'))];
    if (!values.length) return nodes.concat([el('p', C.phrase('measurement.no_survey'))]);
    values.forEach(function (v) {
      var text = C.measurementText(v);
      nodes.push(el('div.measurement', [
        el('p', el('strong', text[0])),
        el('p', text.slice(1).join(' ')),
        S.table(C.measurementDecisionHeader(v), C.measurementDecisionRows(v)),
        el('p.muted', C.measurementDecisionCaption()),
      ]));
    });
    nodes.push(el('details', [
      el('summary', C.measurementReadingsCaption(values[0])),
      S.table(C.measurementReadingHeader(), C.measurementReadingRows(values[0])),
    ]));
    nodes.push(el('p.muted', C.measurementBasis(values[0])));
    return nodes;
  }

  /* [label, usd] pairs the distribution figures mark */
  function costMarks(spread, programme) {
    var marks = C.phraseTable('cost_range.marks');
    return programme
      ? [[marks.estimate, spread.estimate_usd], [marks.budget, spread.budget_usd]]
      : [[marks.boq, spread.boq_usd], [marks.budget, spread.budget_usd]];
  }

  /* The planning figure on the page: which figure is which first, then the
   * sentences, the table and the curve. */
  function costSpreadNodes(text, rows, chart, caption, filename) {
    var header = C.costRangeHeader();
    return [
      el('div.callout', el('p', text[0])),
    ].concat(text.slice(1).map(function (t) { return el('p', t); })).concat([
      S.table([
        { key: 'item', label: header[0] },
        { key: 'usd', label: header[1], align: 'right' },
        { key: 'share', label: header[2], align: 'right' },
      ], rows.map(function (r) { return { item: r[0], usd: r[1], share: r[2] }; })),
      charts.figure(chart, caption, { filename: filename }),
    ]);
  }

  /* ------------------------------------------------------------- work bar */

  /* The engine work the page is waiting for, drawn above the page: what is
   * running, how far it has got, and a button to stop it. The page stays live
   * underneath - the work is in a worker - so the bar covers nothing, and it
   * stays in view as the page scrolls. A job shows only once it has run for
   * WORK_BAR_DELAY_MS, so a quick one never flashes it. Where the page does
   * its own computing there is no delay: the bar has to be on screen before
   * the page stops drawing, or there is no Cancel to press between one
   * sounding and the next. */
  var WORK_BAR_DELAY_MS = 150;
  var work = {};
  var workIds = 0;
  var workBarFrame = null;

  function workBegin(key, label) {
    var job = { id: String(++workIds), key: key, label: label, detail: '',
      fraction: 0, since: Date.now(),
      delay: engine.mode() === 'page' ? 0 : WORK_BAR_DELAY_MS };
    work[key] = job;
    setTimeout(drawWorkBarSoon, job.delay);
    return job;
  }

  function workProgress(job, fraction, detail) {
    if (work[job.key] !== job) return;
    job.fraction = Math.max(0, Math.min(1, fraction || 0));
    if (detail) job.detail = detail;
    drawWorkBarSoon();
  }

  function workEnd(job) {
    if (work[job.key] === job) delete work[job.key];
    drawWorkBarSoon();
  }

  function working(key) {
    return !!work[key];
  }

  function drawWorkBarSoon() {
    if (workBarFrame !== null) return;
    workBarFrame = requestAnimationFrame(function () {
      workBarFrame = null;
      drawWorkBar();
    });
  }

  /* Drawn in place: a bar rebuilt on every progress report would take the
   * Cancel button out from under the pointer about to press it. */
  function drawWorkBar() {
    var host = $('#work-status');
    if (!host) return;
    var now = Date.now();
    var jobs = Object.keys(work).map(function (key) { return work[key]; })
      .filter(function (job) { return now - job.since >= job.delay; });
    var ids = jobs.map(function (job) { return job.id; });
    Array.from(host.children).forEach(function (bar) {
      if (ids.indexOf(bar.getAttribute('data-job')) < 0) host.removeChild(bar);
    });
    jobs.forEach(function (job) {
      var bar = host.querySelector('[data-job="' + job.id + '"]');
      if (!bar) {
        bar = el('div.work-bar', { 'data-job': job.id, 'data-work': job.key }, [
          el('span.spinner'),
          el('div.work-text', [
            el('span.work-label', job.label),
            /* the host announces a job once, as it starts; not every step */
            el('span.work-detail', { 'aria-live': 'off' }),
            el('div.progress-track', { role: 'progressbar', 'aria-label': job.label,
              'aria-valuemin': '0', 'aria-valuemax': '100' }, el('div.progress-fill')),
          ]),
          button('Cancel', function () { cancelWork(job.key); }, { variant: 'ghost',
            title: 'Stop this computation; nothing it has done so far is kept' }),
        ]);
        host.appendChild(bar);
      }
      var percent = Math.round(100 * job.fraction);
      bar.querySelector('.work-detail').textContent = job.detail;
      bar.querySelector('.progress-fill').style.width = percent + '%';
      bar.querySelector('.progress-track').setAttribute('aria-valuenow', String(percent));
    });
  }

  /* The Cancel button. The worker is stopped mid-iteration if need be; on a
   * page with no worker the press is read between soundings, since a task
   * running on the page has it to itself until it returns. */
  function cancelWork(key) {
    if (!work[key]) return;
    if (key === 'invert') {
      inversionRun += 1;
      inversionsStopped = true;
      engine.cancel('invert');
      S.toast('The inversion was stopped, and the results on the page are as ' +
        'they were. The Geophysics page can run it again.', 'warn');
    } else if (key === 'range') {
      rangeRun += 1;
      engine.cancel('sampleRange');
      S.toast('The range of models was stopped; the ranges already sampled are ' +
        'kept, and the Geophysics page can sample the rest.', 'warn');
    } else if (key === 'pumping') {
      engine.cancel('analysePumping');
      S.toast('The pumping analysis was stopped. The test is still loaded, and ' +
        'the Pumping test page can run the analysis again.', 'warn');
    } else if (key === 'terrain') {
      /* the run is dropped with whatever it had read, the worker stopped
       * and the bar taken away (dropTerrainRead), at once even while the
       * page is still reading the files. A read under way cannot be
       * stopped and the run ends only after it, so the card is drawn
       * again here then; in the worker the run ends at once, and draws it
       * as it ends */
      var reading = terrainSession.reading;
      dropTerrainRead(terrainSession);
      if (reading) refresh();
      S.toast('The terrain analysis was stopped, and nothing of it is kept. The tiles ' +
        'are still on the Topography and terrain card, which can analyse them again.', 'warn');
    }
  }

  /* Work in the worker finishes whenever it finishes, and meanwhile somebody
   * may have started typing into the page: a redraw now would throw away a
   * value typed and not yet committed. So the page is redrawn now if no
   * field on it has focus, and otherwise as soon as that field loses it. */
  /* The field a redraw is waiting on. It is remembered as the field rather
   * than as a flag: a field that a redraw took away without losing focus
   * first never blurs, and a flag would then hold back every later redraw. */
  var refreshWaitsOn = null;
  function refresh() {
    var host = $('#page-host');
    var active = document.activeElement;
    var typing = active && active !== host && host.contains(active) &&
      /^(INPUT|TEXTAREA|SELECT)$/.test(active.tagName);
    if (!typing) {
      refreshWaitsOn = null;
      render();
      return;
    }
    if (refreshWaitsOn === active) return;
    refreshWaitsOn = active;
    active.addEventListener('blur', function () {
      /* after the field's own change handler has had its turn */
      setTimeout(function () {
        if (refreshWaitsOn !== active) return;
        refreshWaitsOn = null;
        render();
      }, 0);
    }, { once: true });
  }

  /* ================================================================== pages */

  var PAGES = {};

  /* --- overview ------------------------------------------------------------- */

  PAGES.overview = function () {
    var samples = GWT.data.samples || {};
    var stages = [
      ['Site', 'site', !!store.get('site.community'), !store.get('site.community') ? 'No community named yet'
        : C.sitePosition(store.get('site')) ? 'Project and location recorded' : 'Community named, no GPS position yet'],
      ['Geophysics', 'ves', pageDone('ves'),
        derived.interpretations ? derived.interpretations.length + ' soundings interpreted'
          : 'No sounding loaded'],
      ['Design', 'design', pageDone('design'),
        derived.design ? C.fmtNum(derived.design.total_screen_length_m) + ' m of screen'
          : 'No design yet'],
      ['Pumping test', 'pumping', pageDone('pumping'),
        derived.analysis && derived.analysis.transmissivity_m2_per_day
          ? 'T = ' + S.sig(derived.analysis.transmissivity_m2_per_day, 3) + ' m²/day'
          : (derived.test ? 'Parsed; results pending' : 'No test loaded')],
      ['Water quality', 'quality', pageDone('quality'),
        derived.assessment
          ? (derived.assessment.health_exceedances.length
            ? derived.assessment.health_exceedances.length + ' health ' +
              S.plural(derived.assessment.health_exceedances.length, 'exceedance')
            : C.verdictLong(derived.assessment.verdict_state))
          : 'No analysis loaded'],
      ['Cost', 'costing', pageDone('costing'),
        derived.estimate ? S.money(derived.estimate.total_cost_usd, 0) + ' total cost'
          : 'No estimate yet'],
    ];

    return [
      pageHead('Overview', 'The whole borehole lifecycle in one workspace: site ' +
        'the well, design it, test it, sample it, cost it and hand it over. ' +
        'Everything runs in this browser — no data is uploaded anywhere.'),

      derived.analysis || derived.assessment || derived.design
        ? card('Headline results', [
          S.statRow([
            derived.analysis && derived.analysis.transmissivity_m2_per_day
              ? S.stat('Transmissivity',
                S.sig(derived.analysis.transmissivity_m2_per_day, 3) + ' m²/day',
                'preferred method') : null,
            derived.analysis && derived.analysis.yield_recommendation.safe_yield_m3_per_h
              ? S.stat('Safe yield',
                C.yieldRangeText(derived.analysis.yield_recommendation),
                'with the stated range') : null,
            derived.design
              ? S.stat('Total depth', C.fmtNum(derived.design.total_depth_m) + ' m',
                derived.design.screens.length + ' screened ' +
                S.plural(derived.design.screens.length, 'section')) : null,
            derived.assessment && derived.assessment.wqi
              ? S.stat('Water quality index', String(derived.assessment.wqi.value),
                derived.assessment.wqi.rating) : null,
            derived.estimate
              ? S.stat('Cost per metre', S.money(derived.estimate.cost_per_meter_usd, 0),
                'total cost basis') : null,
          ].filter(Boolean)),
        ]) : null,

      card('Progress', [
        el('div.grid.grid-3', stages.map(function (stage) {
          return el('button.stat.stat-link', {
            type: 'button',
            onclick: function () { goto(stage[1]); },
          }, [
            el('span.stat-label', [stage[0], ' ',
              S.badge(stage[2] ? 'done' : 'to do', stage[2] ? 'ok' : null)]),
            el('span.stat-note', stage[3]),
          ]);
        })),
      ], { note: 'Click a stage to go there.' }),

      card('Start from a sample project', [
        el('p.muted', 'Each sample is a real dataset transcribed from a field ' +
          'report, and loads as the original template workbook, so it exercises ' +
          'exactly the same reader an uploaded file does.'),
        el('div.grid.grid-2', Object.keys(samples).map(function (key) {
          var sample = samples[key];
          return el('div.card', [
            el('div.card-body', [
              el('h3', sample.label),
              el('p.muted', sample.note),
              button('Load ' + sample.label.split(' - ')[0], function () {
                loadSample(key);
              }),
            ]),
          ]);
        })),
      ]),

      card('Or start from your own data', [
        el('div.grid.grid-2', [
          uploadZone('ves', 'VES field data (.xlsx)',
            'One worksheet per sounding, AB/2 · MN · apparent resistivity'),
          uploadZone('drilling', 'Drilling log (.xlsx)',
            'Depth intervals with lithology and water strikes'),
          uploadZone('pumping', 'Pumping test (.xlsx or .docx)',
            'Step or constant discharge with recovery',
            '.xlsx,.xls,.docx'),
          uploadZone('quality', 'Water quality results (.xlsx)',
            'Parameter · value · unit from the laboratory'),
        ]),
        el('p.muted.mt-m',
          'Not sure of the layout? The Templates page has a blank workbook for ' +
          'each of these.'),
      ]),

      installCard(),

      nextStep('New to the toolkit? The guided start walks through one borehole ' +
        'from field sheet to signed report.', 'Guided start', 'guided'),
    ].filter(Boolean);
  };

  /* --- guided start --------------------------------------------------------- */

  PAGES.guided = function () {
    var steps = [
      { key: 'site', label: 'Record the site', page: 'site',
        done: !!store.get('site.community'),
        note: 'Client, community, chiefdom, district and GPS. Every report ' +
          'header and every map comes from this.' },
      { key: 'ves', label: 'Site the borehole', page: 'ves',
        done: pageDone('ves'),
        note: 'Upload the VES sheet. The app inverts each sounding, interprets ' +
          'the layers and ranks the drilling targets.' },
      { key: 'design', label: 'Design the borehole', page: 'design',
        done: pageDone('design'),
        note: 'Screens against the aquifer, casing, gravel pack and sanitary ' +
          'seal, drawn to scale.' },
      { key: 'pumping', label: 'Test the borehole', page: 'pumping',
        done: pageDone('pumping'),
        note: 'Cooper-Jacob, Theis and recovery, then a safe yield and a pump ' +
          'setting depth.' },
      { key: 'quality', label: 'Check the water', page: 'quality',
        done: pageDone('quality'),
        note: 'WHO and national limits, ionic balance, corrosivity and the ' +
          'Piper and Stiff diagrams.' },
      { key: 'costing', label: 'Cost the works', page: 'costing',
        done: pageDone('costing'),
        note: 'A bill of quantities on the RWSN model, with cost and price ' +
          'kept apart.' },
      { key: 'supervision', label: 'Supervise construction', page: 'supervision',
        done: pageDone('supervision'),
        note: 'Stage checklists and the numeric acceptance checks a supervisor ' +
          'applies on site.' },
      { key: 'handover', label: 'Hand over', page: 'handover',
        done: pageDone('handover'),
        note: 'The handover report, the data sheet and the operation and ' +
          'maintenance guidance for the community.' },
    ];
    var doneCount = steps.filter(function (s) { return s.done; }).length;

    return [
      pageHead('Guided start', 'Eight steps, in the order the work actually ' +
        'happens. Each one is a page you can also reach directly from the ' +
        'sidebar; this page just keeps the thread.'),
      card('Progress', [
        el('div.progress-track', el('div.progress-fill', {
          style: { width: (100 * doneCount / steps.length).toFixed(0) + '%' },
        })),
        el('p.muted.mt-s',
          doneCount + ' of ' + steps.length + ' steps complete'),
      ]),
      el('div', steps.map(function (step, i) {
        return card(null, [
          el('div.guided-step', [
            el('div.wizard-step' + (step.done ? '.done' : ''), [
              el('span.n', String(i + 1)),
            ]),
            el('div.guided-step-body', [
              el('h3', step.label),
              el('p.muted', step.note),
            ]),
            button(step.done ? 'Review' : 'Go', function () { goto(step.page); },
              { variant: step.done ? 'ghost' : undefined }),
          ]),
        ]);
      })),
    ];
  };

  /* --- site & maps ---------------------------------------------------------- */

  /* Held outside the render so the field keeps what was typed while the page
   * redraws around it. Cleared when the page is drawn fresh, so a stale
   * value cannot be converted after the input has visibly reset. */
  var latLonEntry = { text: '' };

  /* "lat, lon" as a field crew writes it: the pair, or null where the text
   * was refused.
   *
   * The reading itself is the engine's - C.readLatLon, a port of geo.py - so
   * that the browser and the Python toolkit make the same sense of the same
   * pasted string, including when they refuse it. It reads a hemisphere
   * letter as a sign, reads degrees and minutes as degrees and minutes, and
   * carries the reason for a refusal and the assumption behind a reading
   * back with the numbers. Anything an operator sees uses that reading; this
   * wrapper is for the callers that want only the pair. */
  function parseLatLon(text) {
    var reading = C.readLatLon(text);
    if (reading.lat === null || reading.lon === null) return null;
    return { lat: reading.lat, lon: reading.lon };
  }

  /* "lat, lon" converted into the site's UTM fields: what the paste box's
   * Convert does, and what the degree callout does with the pair typed into
   * the two boxes. */
  function convertLatLon(text) {
    var reading = C.readLatLon(text);
    if (reading.lat === null || reading.lon === null) {
      /* What the parser refused, and why, is what the operator needs:
       * "8 27.942" is two readings 2000 km apart and the sentence says so,
       * where a single generic line said only that something was wrong. */
      S.toast(reading.message + " Enter 'lat, lon' in decimal " +
        'degrees - 8.4657, -13.2317 or 8.4657 N, 13.2317 W - or in ' +
        'degrees and minutes, 8 27.942 N, 13 13.902 W.', 'error');
      return;
    }
    var lat = reading.lat, lon = reading.lon;
    var utm = C.geographicToUtm(lat, lon);
    if ((utm.zone !== 28 && utm.zone !== 29) || utm.hemisphere !== 'N') {
      /* The site fields hold Sierra Leone's two zones. Writing this easting
       * down beside 28N or 29N would relabel the position rather than
       * convert it, and land the site inside the country: an unsigned
       * 13.2317 projected in zone 33 was stored here as a zone-33 easting,
       * 270 km east of Freetown, with nothing said (ROADMAP
       * data-ingestion-3). */
      S.toast(C.pyFixed(lat, 4) + ', ' + C.pyFixed(lon, 4) +
        ' falls in UTM zone ' + utm.zone + utm.hemisphere +
        ", outside Sierra Leone's 28N and 29N, so it cannot be " +
        'stored as a site position. Check the coordinates - a ' +
        'western longitude needs its minus sign or its W.', 'error');
      return;
    }
    store.set('site.easting', S.round(utm.easting, 1));
    store.set('site.northing', S.round(utm.northing, 1));
    store.set('site.utm_zone', utm.zone);
    S.toast('Converted to UTM zone ' + utm.zone + 'N.', 'ok');
    if (reading.message) {
      /* The position was converted, but on a sign the parser supplied
       * rather than one the crew typed, so it is said out loud rather than
       * left inside the reading. */
      S.toast(reading.message, 'warn');
    }
    render();
  }

  PAGES.site = function () {
    var site = store.get('site');
    var mapRadius = store.get('site.mapRadiusKm', 40);
    /* the input below is rendered empty every time, so the buffer behind it
     * must be too — otherwise Convert acts on text the operator can no
     * longer see */
    latLonEntry.text = '';
    function bind(key) {
      return function (value) { store.set('site.' + key, value); renderChrome(); };
    }
    function bindNum(key) {
      return function (value) { store.set('site.' + key, value); render(); };
    }

    var districts = (GWT.data.districts || []).map(function (d) { return d.district; });
    /* Two chiefdoms are called Koya, and two Gbanti, so the table writes the
     * district after them in brackets. With the district chosen above, the
     * name alone is enough, and it is what a sheet and a report say. */
    var chiefdoms = (GWT.data.chiefdomDistrict || [])
      .filter(function (row) { return !site.district || row.district === site.district; })
      .map(function (row) { return site.district ? C.chiefdomLabel(row.chiefdom) : row.chiefdom; });
    /* A project opened from an older file, or read off an older sheet, may
     * carry a name that is not in today's list ("Makari Gbanti" was split in
     * 2017). It is kept and shown as it is written: a list without it would
     * show an empty box, as if no chiefdom had been recorded. */
    if (site.chiefdom && chiefdoms.indexOf(site.chiefdom) < 0) chiefdoms.unshift(site.chiefdom);

    var latlon = siteLatLon();
    /* degrees typed into the two boxes: no position until converted */
    var degreeBoxes = C.degreesInUtmBoxes(site.easting, site.northing);
    var districtWarning = districtNote(site, latlon);
    var mapNode = mapLayers().adminBoundaries ? locatorNode() : null;
    var areaNode = studyAreaNode();
    var local = latlon ? areaWindow(mapRadius) : null;
    var aquiferNode = unitMapNode('aquifer', local), geologyNode = unitMapNode('geology', local);

    return [
      pageHead('Site & maps', 'The header block every report carries, and where ' +
        'the site sits in the country.'),

      card('Project and location', [
        el('div.grid.grid-2', [
          el('div', [
            field('Client', S.textInput(site.client, bind('client'))),
            field('Project', S.textInput(site.project, bind('project'))),
            field('Project reference', S.textInput(site.project_ref, bind('project_ref'))),
            field('Community / village', S.textInput(site.community, bind('community'))),
          ]),
          el('div', [
            field('District', S.selectInput(site.district,
              [{ value: '', label: '— select —' }].concat(districts),
              function (v) { store.set('site.district', v); render(); })),
            field('Chiefdom', S.selectInput(site.chiefdom,
              [{ value: '', label: '— select —' }].concat(chiefdoms),
              bind('chiefdom'))),
            field('Field supervisor', S.textInput(site.supervisor, bind('supervisor'))),
            field('Drilling contractor', S.textInput(site.contractor, bind('contractor'))),
          ]),
        ]),
        el('div.field-row', [
          /* Metres only. These used to invite a longitude and a latitude in
           * degrees, which this app read as degrees and the Python engine as
           * metres near the equator: one project, a placard the gate passed
           * and an identifier nobody could mint. Degrees typed here are now
           * refused by both engines, and the callout below offers to convert
           * them. */
          field('GPS easting (UTM m)', S.numberInput(site.easting, bindNum('easting'))),
          field('GPS northing (UTM m)', S.numberInput(site.northing, bindNum('northing'))),
          field('UTM zone', S.selectInput(site.utm_zone || '',
            [{ value: '', label: 'infer from the easting' },
              { value: '28', label: '28N' }, { value: '29', label: '29N' }],
            function (v) { store.set('site.utm_zone', v ? Number(v) : null); render(); })),
          field('Elevation (m)', S.numberInput(site.elevation_m, bindNum('elevation_m'))),
          field('Date', S.textInput(site.date, bind('date'))),
        ]),
        /* degrees typed into the two boxes, said in the words the gate and
         * the identifier use, with the conversion offered */
        degreeBoxes ? el('div.callout.callout-warn', [
          el('p', degreeBoxes),
          el('div.btn-row', [button('Convert these degrees to UTM', function () {
            /* the operator saying the boxes hold degrees: read exactly as a
             * pasted pair is, so an unsigned longitude is west, and said */
            convertLatLon(String(Number(site.northing)) + ', ' +
              String(Number(site.easting)));
          }, { variant: 'ghost' })]),
        ]) : null,
        /* Field crews read decimal degrees off a phone or a handheld GPS.
         * Pasting them here removes the UTM-conversion friction and the
         * wrong-zone errors that come with it. */
        field('or paste "lat, lon" from a phone or handheld GPS',
          el('div.btn-row', [
            S.textInput('', function (value) { latLonEntry.text = value; },
              { placeholder: '8.4657, -13.2317' }),
            button('Convert to UTM', function () {
              convertLatLon(latLonEntry.text);
            }, { variant: 'ghost' }),
          ])),
        latlon ? el('p.muted', 'Interpreted position: ' + degreesText(latlon) +
          ' (converted from UTM zone ' + latlon.zone + ')' +
          (latlon.chiefdom ? ' — inside ' + C.chiefdomLabel(latlon.chiefdom) + ' chiefdom' +
            (districtOf(latlon.chiefdom) ? ', ' + districtOf(latlon.chiefdom) +
              ' district' : '') : '')) : null,
        /* a position outside the country is said where it is shown, in the
         * words the engine uses. Where the bundled ground does not reach it
         * either, there is no map of the area round it below. */
        latlon && latlon.outside
          ? el('div.callout.callout-bad', el('p', latlon.outside)) : null,
        /* the commonest copy-over error on a field sheet is a district that
         * does not contain the recorded position, so say so where it is seen */
        districtWarning
          ? el('div.callout.callout-warn', el('p', districtWarning)) : null,
      ]),

      mapNode ? card('Where the site sits', [
        charts.figure(mapNode, 'Project location within Sierra Leone',
          { filename: 'site_location' }),
      ]) : null,

      areaNode ? card('Study area', [
        el('p.muted', 'The study area at a scale where the distances can be ' +
          'read off the scale bar: the chiefdom borders, the rivers, the roads ' +
          'and the villages around the site, the survey points and any water ' +
          'points already found' + ((derived.waterPoints || []).length > WATER_POINTS_MARKED
            ? ' (the ' + WATER_POINTS_MARKED + ' nearest of the ' +
              S.thousands(derived.waterPoints.length) + ' loaded)' : '') +
          ', with a thumbnail of the country showing where in it this is. The ' +
          'thumbnail is left out where points lie in every corner of the map. It ' +
          'is the map the reports open on.'),
        charts.figure(areaNode, 'Study area' + (hasInset(areaNode)
          ? ' with its location in Sierra Leone inset. ' : '. ') +
          studyAreaSources(areaNode), { filename: 'study_area_map' }),
      ]) : null,

      card('Geology and aquifers', [
        el('p.muted', 'Report-ready context from freely licensed datasets: ' +
          'geology from the USGS Geologic Map of Africa, and aquifer type and ' +
          'productivity from the BGS Africa Groundwater Atlas. These are the ' +
          'same layers the geophysical survey and handover reports carry.'),
        latlon ? field('Local map window (km around the site)',
          S.numberInput(mapRadius, function (value) {
            store.set('site.mapRadiusKm', S.clamp(Number(value) || 40, 5, 400));
            render();
          }, { min: 5, max: 400, step: 5 })) : el('p.muted',
          'Without site coordinates the national maps are drawn unmarked; ' +
          'enter a position above for the local window.'),
        latlon && !geologyNode ? el('div.callout.callout-bad',
          el('p', C.outsideCountrySentence(latlon.lat, latlon.lon))) : null,
        charts.figure(aquiferNode,
          'Aquifer type and productivity (BGS Africa Groundwater Atlas, CC BY-SA 4.0)',
          { filename: 'aquifer_map' }),
        charts.figure(geologyNode, 'Geology (USGS Geologic Map of Africa)',
          { filename: 'geology_map' }),
      ]),

      terrainCard(),

      card('Interactive map', [
        el('p.muted', 'The maps above are pictures, which is what a report ' +
          'needs. This writes the same survey as a GeoLibre project file — an ' +
          'open, plain-JSON map format — so it can be panned, zoomed, clicked ' +
          'and put over satellite imagery instead. GeoLibre is free and open ' +
          'source, and the file opens in its web app, its desktop app, its ' +
          'phone apps and in a Jupyter notebook. Nothing is uploaded: the ' +
          'project is assembled in this page and saved to this machine. With ' +
          'a GPS fix it also draws the separation distances as rings round ' +
          'the wellhead: the ground a latrine, a burial ground or another ' +
          'well has to stay out of. The Python app also keeps each ' +
          'continuous surface clipped to the surveyed ground, and the ' +
          'drill-target score, as a GeoTIFF for a GIS; this page draws the ' +
          'surfaces only as pictures.'),
        el('div.btn-row', [
          button('Save GeoLibre project', function () {
            saveGeolibreProject();
          }, { variant: 'primary' }),
          el('a.btn.btn-ghost', {
            href: GWT.geolibre.WEB_APP, target: '_blank', rel: 'noopener',
          }, 'Open GeoLibre'),
        ]),
        el('p.muted', 'Open GeoLibre and use Project → Open on the saved file, ' +
          'or drag it onto the map. A file on this machine has no address, so ' +
          'there is no link that can carry it; publish the project somewhere ' +
          'and it opens directly from a link.'),
        el('p.muted', 'The project opens on a blank background rather than a ' +
          'basemap: switching one on is the first request it makes to the ' +
          'network, and that is your decision rather than this app\'s. Layer ' +
          'attributions travel inside the file — the aquifer layer is ' +
          'CC BY-SA 4.0, so a project carrying it inherits ShareAlike.'),
      ]),

      deskStudyCard(),

      nextStep('With the site recorded, upload the geophysical survey to choose ' +
        'the drilling point.', 'Geophysics', 'ves'),
    ];
  };

  /* Everything a GeoLibre project needs is already in the page: the site,
   * the drill targets scored from the soundings, any water points that have
   * been loaded, and the bundled boundary, geology and aquifer layers. This
   * gathers them; gwt-geolibre.js knows what to do with them. */
  function saveGeolibreProject() {
    var latlon = siteLatLon();
    var site = store.get('site') || {};
    /* Without a GPS fix the chiefdom, or failing that the district, is
     * still an area worth opening on - the same resolution the local
     * geology and aquifer maps use. With none of the three there is
     * nothing to centre on, and the bundled layers alone would write a
     * megabyte of Sierra Leone with the site missing from it. */
    var area = areaWindow(store.get('site.mapRadiusKm') || 40);
    if (!area) {
      S.toast('Enter the site coordinates, or its chiefdom or district — a ' +
        'project with no position has nothing to centre on.', 'warn');
      return;
    }
    var geo = mapLayers() || {};
    var interpretations = (derived || {}).interpretations || [];
    var zone = site.utm_zone ||
      (site.easting ? C.inferZoneForSierraLeone(site.easting) : null);
    var project = GWT.geolibre.saveForSite({
      community: site.community, chiefdom: site.chiefdom,
      district: site.district, client: site.client, project: site.project,
      lat: latlon ? latlon.lat : null,
      lon: latlon ? latlon.lon : null,
      zone: zone,
      area: area,
      /* Scores are in projected metres. Without a zone they cannot be
       * placed, and guessing one puts half the country in the Atlantic. */
      suitability: (interpretations.length && zone != null)
        ? C.assessSiting(interpretations, config().ves) : null,
      waterPoints: (derived || {}).waterPoints || null,
      chiefdoms: geo.chiefdomBoundaries, geology: geo.geology,
      hydrogeology: geo.hydrogeology,
      windowKm: Number(store.get('site.mapRadiusKm')) || 40,
    });
    S.toast(project.layers.length + ' layers saved as a GeoLibre project' +
      (area.exact ? '.' : ', centred on ' + area.label +
        ' — this site has no GPS fix, so no position is marked.'), 'ok');
  }

  /* Sierra Leone lies in UTM zones 28N and 29N; the easting alone identifies
   * the zone, so it is inferred rather than guessed. A pair of small numbers
   * typed into the two boxes is degrees and no position at all, in both
   * engines (C.degreesInUtmBoxes): the site page says so and offers to
   * convert it, reading it the way a pasted "lat, lon" is read, so a
   * longitude typed without its western sign is read as west and the
   * reading says so. It was read as degrees here and as metres by the
   * Python engine, which put the same project 940 km apart.
   *
   * `outside` is the sentence check_site_consistency writes for a position
   * outside the country; the site page shows it. */
  function siteLatLon() {
    /* read once, in the core, so the readiness gate refuses the position the
     * site page flags */
    var ll = C.sitePosition(store.get('site'));
    if (!ll) return null;
    ll.outside = C.outsideCountryNote(ll.lat, ll.lon);
    ll.chiefdom = chiefdomAt(ll.lat, ll.lon);
    return ll;
  }

  /* A position as a reader writes it: "8.46570° N, 13.23170° W". The site
   * page printed the signed longitude against an E, so a correct western fix
   * read "-13.23170°E". */
  function degreesText(latlon) {
    return C.pyFixed(Math.abs(latlon.lat), 5) + '° ' + (latlon.lat >= 0 ? 'N' : 'S') +
      ', ' + C.pyFixed(Math.abs(latlon.lon), 5) + '° ' + (latlon.lon >= 0 ? 'E' : 'W');
  }

  /* --- topography and terrain (PLAN.md step 4.1) ---------------------------
   *
   * No elevation model is bundled with the app and none is downloaded (the
   * relief behind the other maps is a coloured picture of about 1 km a cell,
   * and nothing is calculated from it), so the terrain is worked out from
   * tiles the operator drops on the card. They are not kept with the sources
   * a sheet is: a File costs nothing until it is read, and it is read only in
   * the parts asked for - its directories when it is added, and the blocks
   * the window meets when the terrain is analysed. Nothing of it is saved
   * with the project, and another project, opened or started, or the
   * workspace reset, drops it all (forgetTerrain).
   */
  function blankTerrainSession() {
    return {
      /* the files, in the order they were added */
      files: [],
      /* File -> {found, refusal}: what elevationFile opened, or why it
       * refused the file; a file still being opened has no entry */
      opened: new Map(),
      declared: 'detect', declaredText: '',
      /* null until the operator sets them: the configuration's default */
      radiusKm: null, areaKm2: null,
      /* counts the runs asked for, so that an answer to an older one, or to
       * files since replaced, is dropped */
      run: 0,
      /* a run is reading the files or analysing them, and whether it is
       * still reading the blocks out of the files on the page */
      running: false, reading: false,
      /* what the engine read of the window, and why the last run was refused */
      read: null, refusal: '',
      /* what the page keeps of the analysis of the read (terrainResult),
       * and the figures drawn from it, by name: relief, wetness, curvature
       * and directions; a figure set to null is drawn again, and all four
       * are when the page's colours are no longer those they were drawn
       * in (figuresIn) */
      result: null, figures: null, figuresIn: '',
    };
  }
  var terrainSession = blankTerrainSession();

  /* Another project replaces this one, or the workspace is reset: the
   * tiles, the settings chosen on the card and all made of them belong to
   * the outgoing site, and are dropped as the Python app drops its dem_
   * and terrain_ keys when a project is loaded. A run still going is
   * stopped, and its answer finds a new session and is not shown. */
  function forgetTerrain() {
    dropTerrainRead(terrainSession);
    terrainSession = blankTerrainSession();
  }

  /* What the operator can say the files are, as the Python app offers it. */
  var TERRAIN_SOURCES = [
    { value: 'detect', label: 'Detect from the file names' },
    { value: 'copernicus_glo30', label: 'Copernicus GLO-30' },
    { value: 'srtm', label: 'SRTM' },
    { value: 'other', label: 'Another source' },
  ];

  /* What a file was recognised as, from its name and georeferencing
   * together, in the file list. */
  var TERRAIN_DETECTED = {
    copernicus_glo30: 'recognised as Copernicus GLO-30',
    srtm: 'recognised as SRTM',
    hgt: 'SRTM format, source not stated',
    unidentified: 'source not recognised',
  };

  /* A GeoTIFF is opened as geotiff.open_geotiff opens one: its first 64 KiB,
   * which hold every directory of a cloud-optimised file, then each range
   * still missing rounded up to 64 KiB, for at most 16 more rounds. */
  var TERRAIN_READ_UNIT = 65536;
  var TERRAIN_ROUNDS = 16;

  async function fileBytes(file, offset, length) {
    return new Uint8Array(await file.slice(offset, offset + length).arrayBuffer());
  }

  /* One file opened for its layout alone (C.elevationFile): an .hgt from its
   * name and length, with nothing read, a GeoTIFF from its directories.
   * Refused, it throws the engine's sentence. */
  async function openElevationFile(file) {
    var name = file.name, size = file.size;
    var chunks = [];
    var found = C.elevationFile(name, size, chunks);
    for (var round = 0; Array.isArray(found) && round <= TERRAIN_ROUNDS; round++) {
      for (var k = 0; k < found.length; k++) {
        var offset = found[k][0];
        var length = Math.ceil(found[k][1] / TERRAIN_READ_UNIT) * TERRAIN_READ_UNIT;
        chunks.push([offset, await fileBytes(file, offset, Math.min(length, size - offset))]);
      }
      found = C.elevationFile(name, size, chunks);
    }
    if (Array.isArray(found)) {
      throw new Error(C.phrase('terrain.ends_early', { file: name, part: 'image directory' }));
    }
    return found;
  }

  /* What the operator declared, as the engine takes it: their own words
   * count only for another source. */
  function terrainDeclared(session) {
    return [session.declared, session.declared === 'other' ? session.declaredText : ''];
  }

  /* The engine tasks a terrain run asks for. */
  var TERRAIN_TASKS = ['readElevation', 'analyseTerrain'];

  /* The read, and whatever was made of it, no longer describe the files or
   * their source: they are dropped, and a run still going is stopped, so
   * that the worker is not kept busy on an answer nobody will see, and its
   * bar goes with it. Bumping the run is what drops that answer if it
   * arrives all the same: the engine cannot stop the page's own reads of
   * the files. */
  function dropTerrainRead(session) {
    session.run += 1;
    if (session.running) {
      engine.cancel(TERRAIN_TASKS);
      if (work.terrain) workEnd(work.terrain);
    }
    session.running = false;
    session.reading = false;
    session.read = null;
    session.refusal = '';
    session.result = null;
    session.figures = null;
  }

  /* Files dropped or picked join the list, a file under a name already
   * listed taking its place, and each is opened at once, so a refusal or a
   * question about its source shows beside its name before anything is
   * analysed. */
  async function addTerrainFiles(files) {
    if (!files || !files.length) return;
    var session = terrainSession;
    files.forEach(function (file) {
      session.files = session.files.filter(function (f) { return f.name !== file.name; })
        .concat([file]);
    });
    dropTerrainRead(session);
    render();
    for (var i = 0; i < files.length; i++) {
      var file = files[i], opened;
      try {
        opened = { found: await openElevationFile(file), refusal: '' };
      } catch (e) {
        opened = { found: null, refusal: e.message };
      }
      if (terrainSession === session && session.files.indexOf(file) >= 0) {
        session.opened.set(file, opened);
      }
    }
    refresh();
  }

  function removeTerrainFile(file) {
    var session = terrainSession;
    session.files = session.files.filter(function (f) { return f !== file; });
    session.opened.delete(file);
    dropTerrainRead(session);
    render();
  }

  /* The bytes of each block the plan names, read as C.elevationBlockRanges
   * says, which is how the Python app reads them: file by file, blocks
   * within 64 KiB of each other in one read of at most 16 MiB, the edge
   * blocks of a missing tile included. Each block is cut out with slice,
   * never subarray, so that it holds a buffer of its own: the request to the
   * worker is a copy, and a view would carry the whole read with it.
   * `heard(fraction)` is told how many of the reads are done. Once
   * `current()` says the run is no longer wanted, no further read is
   * started, and the answer is null. */
  async function terrainBlocks(plan, session, heard, current) {
    var fileOf = new Map();
    session.files.forEach(function (file) {
      fileOf.set(session.opened.get(file).found, file);
    });
    var blocks = plan.blocks.map(function () { return null; });
    var reads = C.elevationBlockRanges(plan);
    for (var r = 0; r < reads.length; r++) {
      if (!current()) return null;
      var read = reads[r], bytes;
      try {
        bytes = await fileBytes(fileOf.get(plan.files[read.file]), read.offset, read.length);
      } catch (e) {
        throw new Error('Could not read ' + read.name + ': ' + e.message);
      }
      read.blocks.forEach(function (b) {
        var at = plan.blocks[b].offset - read.offset;
        blocks[b] = bytes.slice(at, at + plan.blocks[b].length);
      });
      heard((r + 1) / reads.length);
    }
    return blocks;
  }

  function terrainRadius(session) {
    return session.radiusKm !== null ? session.radiusKm
      : config().terrain.analysis_radius_km;
  }

  function terrainArea(session) {
    return session.areaKm2 !== null ? session.areaKm2
      : config().terrain.drainage_area_km2;
  }

  /* A device that says it has 2 GB of memory or less is asked before a
   * window of more than a million cells is analysed, since the worker
   * holds the whole window several times over while it works, and a phone
   * short of memory may answer by closing the tab. Only Chromium browsers
   * say how much memory a device has (navigator.deviceMemory, rounded);
   * the others are never asked. */
  var TERRAIN_LOW_MEMORY_GB = 2;
  var TERRAIN_ASK_CELLS = 1000000;

  function terrainNeedsAsking(plan) {
    /* deviceMemory is not in the DOM library tsc checks this file against */
    var memory = /** @type {any} */ (navigator).deviceMemory;
    return memory !== undefined && memory <= TERRAIN_LOW_MEMORY_GB && plan.cells > TERRAIN_ASK_CELLS;
  }

  /* The question, in the browser's own words: the Python app runs on a
   * computer, and never asks it. */
  function askTerrainMemory() {
    var asked = S.modal('This device may run short of memory', el('p',
      'This device reports 2 GB of memory or less; a window this size may close the tab. ' +
      'Run it anyway?'), [
      button('Run it anyway', function () {
        asked.close();
        runTerrain(true);
      }, { variant: 'primary' }),
    ]);
  }

  /* "Analyse the terrain". The window is planned around the site on the
   * page, which is quick: its centre, the square shown and the margin
   * beyond it, the cap, and the blocks each file must give up. Those blocks
   * are read here and handed to the engine worker, which turns them into
   * the window's grid and the read report, and then analyses the grid. The
   * work bar names each stage as the engine does, and its Cancel stops the
   * run (cancelWork). The lines are traced at the card's threshold, as the
   * Python app traces them; one changed while the run was going is traced
   * again from its answer (retraceTerrain). `asked` is true once a device
   * short of memory has been told to go ahead with a large window. */
  async function runTerrain(asked) {
    var session = terrainSession;
    var cfg = config();
    cfg.terrain.drainage_area_km2 = terrainArea(session);
    var latlon = siteLatLon();
    var plan = null, refusal = '';
    try {
      var files = session.files.map(function (file) { return session.opened.get(file).found; });
      var centre = C.windowCentre(store.get('site'), latlon, files);
      plan = C.planElevationWindow(files, centre, terrainRadius(session), cfg, null,
        terrainDeclared(session));
    } catch (e) {
      refusal = e.message;
    }
    /* asked first, with what is on the card left as it is */
    if (plan && !asked && terrainNeedsAsking(plan)) {
      askTerrainMemory();
      return;
    }
    var run = ++session.run;
    function current() { return terrainSession === session && session.run === run; }
    session.read = null;
    session.refusal = refusal;
    session.result = null;
    session.figures = null;
    if (!plan) {
      render();
      return;
    }
    session.running = true;
    var stageRead = C.phrase('terrain.stage_read');
    var job = workBegin('terrain', 'Analysing the terrain');
    workProgress(job, 0, stageRead);
    /* a part of the run, from `from` to `from + width` of the bar: reading
     * the files, reading the window out of their blocks, analysing it */
    function heard(from, width) {
      return function (fraction, label) {
        workProgress(job, from + width * fraction, label || stageRead);
      };
    }
    render();
    try {
      session.reading = true;
      var blocks = await terrainBlocks(plan, session, heard(0, 0.05), current);
      if (!current()) return;
      session.reading = false;
      var read = await engine.readElevation(plan, blocks, cfg, { onProgress: heard(0.05, 0.05) });
      if (!current()) return;
      session.read = read;
      refresh();
      /* The grid is sent once, as itself. The read goes with it for the
       * captions, which take its surface note and its plan, so it goes
       * without the grid and the other layers of a value a cell. */
      var answer = await engine.analyseTerrain(read.grid, cfg,
        Object.assign({}, read, { grid: null, assumedSea: null, reasons: null }), read.centre.label,
        { onProgress: heard(0.1, 0.9) });
      if (!current()) return;
      session.result = terrainResult(read, answer, cfg, latlon);
      retraceTerrain(session);
    } catch (e) {
      if (!current() || engine.isCancelled(e)) return;
      /* a refusal is the engine's sentence; a worker that stopped says
       * so in its own */
      session.refusal = e.message;
    } finally {
      /* Of the read, the page keeps what the card, the captions and the
       * GeoJSON take from it: its notes and plan, its credits, and the
       * grid's axes, label and source. Its layers of a value a cell (the
       * heights, the assumed sea and the reasons) went to the engine with
       * the request, and nothing on the page reads them once it has
       * answered. */
      if (read) {
        read.grid.z = null;
        read.grid.assumedSea = null;
        read.assumedSea = null;
        read.reasons = null;
      }
      workEnd(job);
      if (current()) {
        session.running = false;
        session.reading = false;
      }
      refresh();
    }
  }

  /* What the page keeps of an analysis: the worker's answer (the display
   * layers, the core at full size, the lines, the summary and the
   * captions, and the lineament candidates with theirs), the settings it
   * was worked out with and the threshold its lines were traced at, the sea
   * cells of the analysed window (assumed sea included; class 2), which the
   * GeoJSON's description reads, and the two GeoJSON files. The figures
   * star the site the window was centred on where it has a GPS fix, named
   * by its community or "Site", as the Python figures mark it
   * (regional._mark_site). */
  function terrainResult(read, answer, cfg, latlon) {
    var cls = answer.core.cls, sea = 0;
    for (var i = 0; i < cls.length; i++) if (cls[i] === 2) sea += 1;
    var result = Object.assign({}, answer, { cfg: cfg, areaKm2: cfg.terrain.drainage_area_km2,
      seaCells: sea, site: latlon ? { lon: latlon.lon, lat: latlon.lat,
        label: store.get('site.community') || 'Site' } : null });
    result.geojson = terrainGeoJson(read, result);
    result.lineamentGeojson = C.lineamentGeoJson(result.lineaments, read.grid.lons, read.grid.lats, {
      label: read.grid.label, figure_credit: read.figureCredit, notice: read.notice, surface: read.surface,
      radius: read.plan.radiusKm, centre: read.centre,
    });
    terrainPlan(read, result);
    return result;
  }

  /* The survey plan (PLAN.md step 4.3), laid across the candidates within
   * the service radius of the site, as the Python app lays it in the same
   * press: it needs the site's GPS fix, and keeps clear of the water points
   * the page holds now, which it keeps with it (planWaterPoints). Its
   * captions, or why there is no plan, and its GPX and GeoJSON, written
   * only where it lays a line. A new threshold lays it again
   * (retraceTerrain), as a press in the Python app does. */
  function terrainPlan(read, result) {
    var cfg = result.cfg;
    result.planWaterPoints = (derived || {}).waterPoints || null;
    /* and how far round the site they were looked up, so that a lookup
     * short of a water point's reach says so rather than leaving a peg in
     * a ring it never loaded */
    result.planSearchedM = result.site ? waterPointsSearched(result.site) : null;
    result.plan = result.site ? C.surveyPlan(result.lineaments, result.core, result.parts,
      [result.site.lon, result.site.lat], result.planWaterPoints, cfg.terrain, cfg.ves, undefined,
      result.planSearchedM) : null;
    result.planCaptions = C.surveyPlanCaptions(result.plan, read.centre.label);
    var laid = !!result.plan && result.plan.basis !== 'none';
    var told = { where: read.centre.label, label: read.grid.label, site_label: store.get('site.community') || 'Site' };
    result.planGpx = laid ? C.surveyPlanGpx(result.plan, result.core.lons, result.core.lats, told) : null;
    result.planGeoJson = laid ? C.surveyPlanGeoJson(result.plan, result.core.lons, result.core.lats, told) : null;
    /* what the desk study says of it (PLAN.md step 4.4), from the captions
     * merged as the Python app merges them */
    result.desk = C.deskStudyTerrain(result.lineaments, result.plan, result.core.lons, result.core.lats,
      Object.assign({}, result.captions, result.lineamentCaptions, result.planCaptions), read.grid.label);
  }

  /* The drainage lines shown, as GeoJSON, told what terrain.geojson_meta
   * tells it in the Python app, so that its description says what the
   * captions say. */
  function terrainGeoJson(read, result) {
    var settings = result.cfg.terrain;
    return C.drainageGeoJson(result.core, result.parts, {
      label: read.grid.label, figure_credit: read.figureCredit, notice: read.notice,
      surface: read.surface, area: settings.drainage_area_km2, radius: read.plan.radiusKm,
      margin: read.plan.marginKm, centre: read.centre, fill_note_m: settings.fill_note_m,
      sea_clean: read.grid.seaClean, sea_cells: result.seaCells, sea_level_m: settings.sea_level_m,
    });
  }

  /* A new drainage threshold for the analysis on show, worked out on the
   * page from the core the worker handed over, without analysing the
   * ground again. The lines are traced afresh by C.drainageLinks, the one
   * function both apps trace with, on the same core, so they are the
   * lines an analysis at this threshold draws in either app. What names
   * the threshold follows them: the summary's counts of line cells
   * (C.streamCounts, which the analysis counts them with), which the
   * relief's caption gives a share of, the captions (C.terrainCaptions,
   * given the parts of an analysis it reads) and the GeoJSON. Nothing else
   * depends on the threshold but the survey plan, which keeps clear of the
   * lines, so of the figures only the relief and the plan are drawn again. */
  function retraceTerrain(session) {
    var result = session.result, read = session.read, area = terrainArea(session);
    if (!result || !read || result.areaKm2 === area) return;
    var cfg = Object.assign({}, result.cfg, {
      terrain: Object.assign({}, result.cfg.terrain, { drainage_area_km2: area }) });
    var lines = C.drainageLinks(result.core, area);
    var summary = Object.assign({}, result.summary, C.streamCounts(result.core, area));
    var captions = C.terrainCaptions({ grid: read.grid, core: result.core, settings: cfg.terrain,
      summary: summary, kCells: result.kCells }, read, read.centre.label);
    var next = Object.assign({}, result, { cfg: cfg, areaKm2: area, links: lines.links,
      parts: lines.parts, summary: summary, captions: captions });
    next.geojson = terrainGeoJson(read, next);
    terrainPlan(read, next);
    session.result = next;
    if (session.figures) {
      session.figures.relief = null;
      session.figures.plan = null;
    }
  }

  function sizeText(bytes) {
    return bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB'
      : bytes >= 1e6 ? (bytes / 1e6).toFixed(1) + ' MB'
        : (bytes / 1e3).toFixed(1) + ' kB';
  }

  /* The drop zone, its handlers as uploadZone has them. Any file can be
   * picked: an accept list makes Android's picker grey out .hgt, and each
   * file is read to see what it is. */
  function terrainDropZone() {
    var zone = el('div.upload-zone', {
      tabindex: '0', role: 'button',
      onclick: function () { pick(); },
      onkeydown: function (e) {
        if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); pick(); }
      },
    }, [
      el('strong', 'Elevation model tiles'),
      el('span', 'Click or drop GeoTIFF (.tif) or SRTM-format (.hgt) tiles here'),
    ]);
    function pick() { S.pickFile('', true).then(addTerrainFiles); }
    zone.addEventListener('dragover', function (e) {
      e.preventDefault(); zone.classList.add('over');
    });
    zone.addEventListener('dragleave', function () { zone.classList.remove('over'); });
    zone.addEventListener('drop', function (e) {
      e.preventDefault(); zone.classList.remove('over');
      addTerrainFiles(Array.prototype.slice.call(e.dataTransfer.files || []));
    });
    return zone;
  }

  /* A file in the list: its size and the source it was recognised as, or
   * why it was refused, and what is said about it alone, in the engine's
   * words under the source declared now. */
  function terrainFileNode(session, file) {
    var opened = session.opened.get(file);
    var details = [sizeText(file.size)];
    if (!opened) details.push('opening…');
    else if (opened.found) details.push(TERRAIN_DETECTED[opened.found.sourceId]);
    return el('div.terrain-file', { 'data-file': file.name }, [
      el('div.btn-row', [
        el('strong', file.name),
        el('span.muted', details.join(' · ')),
        button('Remove', function () { removeTerrainFile(file); }, { variant: 'ghost' }),
      ]),
      opened && opened.refusal
        ? el('div.callout.callout-bad', el('p', opened.refusal)) : null,
      opened && opened.found
        ? C.fileNotes(opened.found, terrainDeclared(session)).map(function (note) {
          return el('div.callout.callout-warn', el('p', note));
        }) : null,
    ]);
  }

  /* What the read found, sentence by sentence, as both apps say it under
   * the file list. */
  function terrainReadNodes(read) {
    return el('div.terrain-read.wrap-anywhere',
      read.notes.map(function (note) { return el('p', note); }));
  }

  /* The four figures, by the name the captions give each, which also
   * names its files as the Python app saves them (terrain_<name>.png and
   * .svg), and the builder in gwt-charts.js that draws it; then the
   * lineament candidates' two (PLAN.md step 4.2), named by their own
   * captions and drawn the same way, the rose only where there is a
   * candidate. */
  var TERRAIN_FIGURES = [
    ['relief', 'terrainRelief'], ['wetness', 'wetnessMap'], ['curvature', 'curvatureMaps'],
    ['directions', 'hillshadeDirections'],
  ];
  var LINEAMENT_FIGURES = [['lineaments', 'lineamentMap'], ['rose', 'lineamentRose']];

  /* The figures of the analysis on show, each with the engine's captions
   * under it and its PNG and SVG buttons; the survey plan's figure and its
   * soundings where it lays a line, or why there is none; and the drainage
   * lines and the lineament candidates as GeoJSON and the plan as GPX and a
   * GeoLibre project, as the Python app writes them. A figure is drawn once
   * and kept: the four from a display of 1024 cells a side take most of a
   * second, and the page is drawn again at every change on it. One set to
   * null (a new threshold sets the relief's and the plan's) is drawn again,
   * and all of them are when the theme has changed the colours they were
   * drawn in, which are the page's (charts.palette). */
  function terrainFigureNodes(session) {
    var result = session.result;
    var colours = JSON.stringify(charts.palette());
    if (!session.figures || session.figuresIn !== colours) {
      session.figures = { relief: null, wetness: null, curvature: null, directions: null, lineaments: null,
        rose: null, plan: null };
      session.figuresIn = colours;
    }
    var figures = session.figures;
    var opts = { parts: result.parts, summary: result.summary, captions: result.captions,
      site: result.site, figureCredit: session.read.figureCredit, cfg: result.cfg.terrain };
    var lineamentOpts = Object.assign({}, opts, {
      captions: Object.assign({}, result.captions, result.lineamentCaptions), lineaments: result.lineaments,
      axes: { lons: session.read.grid.lons, lats: session.read.grid.lats } });
    var lineamentFigures = result.lineaments.lineaments.length ? LINEAMENT_FIGURES : LINEAMENT_FIGURES.slice(0, 1);
    var laid = !!result.planGpx;
    if (laid && !figures.plan) {
      figures.plan = charts.surveyPlanMap(result.display, Object.assign({}, lineamentOpts, {
        captions: Object.assign({}, lineamentOpts.captions, result.planCaptions), plan: result.plan }));
    }
    return [
      TERRAIN_FIGURES.map(function (entry) {
        var name = entry[0];
        if (!figures[name]) figures[name] = charts[entry[1]](result.display, opts);
        return charts.figure(figures[name], result.captions[name], { filename: 'terrain_' + name });
      }),
      lineamentFigures.map(function (entry) {
        var name = entry[0];
        if (!figures[name]) {
          figures[name] = charts[entry[1]](name === 'rose' ? result.lineaments : result.display, lineamentOpts);
        }
        return charts.figure(figures[name], result.lineamentCaptions[name], { filename: 'terrain_' + name });
      }),
      laid ? charts.figure(figures.plan, result.planCaptions.plan, { filename: 'terrain_plan' })
        : el('p.muted', { 'data-plan': 'none' }, result.planCaptions.plan),
      laid && result.plan.soundings.length ? terrainPlanTable(result) : null,
      el('div.btn-row', [
        button('Drainage lines (GeoJSON)', function () {
          S.download('drainage_lines.geojson', result.geojson, 'application/geo+json');
        }, { variant: 'ghost' }),
        button('Lineament candidates (GeoJSON)', function () {
          S.download('lineament_candidates.geojson', result.lineamentGeojson, 'application/geo+json');
        }, { variant: 'ghost' }),
        laid ? button('Survey plan (GPX)', function () {
          S.download('survey_plan.gpx', result.planGpx, 'application/gpx+xml');
        }, { variant: 'ghost' }) : null,
        laid ? button('Survey plan (GeoLibre)', function () {
          GWT.geolibre.saveSurveyPlan({ planGeoJson: result.planGeoJson, lineamentGeoJson: result.lineamentGeojson,
            waterPoints: result.planWaterPoints, site: { lat: result.site.lat, lon: result.site.lon,
              label: store.get('site.community') || '' } });
        }, { variant: 'ghost' }) : null,
      ]),
    ];
  }

  /* The proposed soundings as both apps list them under the plan: each
   * one's name, line, distance along it, position and what is said of it
   * (C.surveySoundingText). */
  function terrainPlanTable(result) {
    var plan = result.plan;
    return S.table([
      { key: 'name', label: 'Sounding' }, { key: 'line', label: 'Line', align: 'right' },
      { key: 'at', label: 'Along the line (m)', align: 'right' },
      { key: 'lat', label: 'Latitude', align: 'right' }, { key: 'lon', label: 'Longitude', align: 'right' },
      { key: 'text', label: 'Where and how' },
    ], plan.soundings.map(function (x) {
      var p = C.lineamentLonLat(plan, result.core.lons, result.core.lats, x.point);
      return { name: C.phrase('survey_plan.ves_name', { n: x.id }), line: x.line, at: C.pyFixed(x.at_m, 1),
        lat: C.pyFixed(p[1], 6), lon: C.pyFixed(p[0], 6), text: C.surveySoundingText(plan, x) };
    }));
  }

  /* The Copernicus licence's liability sentence, in small print where the
   * files hold a Copernicus tile: under the downloads once there are
   * figures, as the Python app prints it, and under the read report until
   * then. */
  function terrainNotice(read) {
    return read.notice ? el('p.muted.terrain-notice', el('small', read.notice)) : null;
  }

  function terrainCard() {
    var session = terrainSession;
    var waiting = session.files.some(function (file) { return !session.opened.has(file); });
    var refused = session.files.some(function (file) {
      var opened = session.opened.get(file);
      return !!opened && !!opened.refusal;
    });
    return itemNode('terrain', card('Topography and terrain', [
      el('p.muted', 'No elevation model is bundled with this app and none is ' +
        'downloaded. ' + C.phrase('terrain.relief_picture') + ' The terrain ' +
        'is worked out from tiles you supply: ' +
        'GeoTIFF tiles (.tif) in longitude and latitude, as Copernicus GLO-30 ' +
        'and USGS EarthExplorer SRTM tiles are published and as QGIS saves a ' +
        'clip, and SRTM-format tiles (.hgt), several tiles joined into one ' +
        'model. Keep the names the tiles came with: an .hgt tile is placed by ' +
        'its name alone. Copernicus GLO-30 tiles can be downloaded by hand ' +
        'from the copernicus-dem-30m bucket of the Registry of Open Data on ' +
        'AWS, and NASA SRTM and NASADEM tiles from NASA Earthdata or USGS ' +
        'EarthExplorer. The tiles on viewfinderpanoramas are void-filled ' +
        'compilations of several sources: declare them as Another source. ' +
        'The files are read in this browser, only the parts the window ' +
        'needs, and nothing is uploaded.'),
      /* the terrain work the Python app alone does, and that neither app's
       * reports carry it yet, said before any file is added, as the
       * Python app's Topography tab says it above its uploader */
      el('div.callout.callout-info.terrain-scope', [
        el('p', C.phrase('terrain.python_only')),
        el('p', C.phrase('terrain.not_in_reports')),
      ]),
      terrainDropZone(),
      /* a tile's name is one long word, which a phone has to break, in the
       * list and in the sentences that name it */
      session.files.length ? el('div.terrain-files.wrap-anywhere.mt-s.mb-m',
        session.files.map(function (file) { return terrainFileNode(session, file); })) : null,
      el('div.field-row', [
        field('Source of the elevation model', S.selectInput(session.declared, TERRAIN_SOURCES,
          function (value) {
            session.declared = value;
            dropTerrainRead(session);
            render();
          }), 'Detected, a tile is credited as Copernicus GLO-30 or SRTM only when ' +
          'its name and its georeferencing agree; a source stated here wins.'),
        session.declared === 'other' ? field('The source, in your own words',
          S.textInput(session.declaredText, function (value) {
            session.declaredText = value;
            dropTerrainRead(session);
            render();
          }), 'Named in the figures\' credit line as you write it.') : null,
      ]),
      el('div.field-row', [
        field('Radius of the square shown (km)', S.numberInput(terrainRadius(session),
          function (value) {
            session.radiusKm = value === null ? null : S.clamp(value, 1, 50);
            render();
          }, { min: 1, max: 50, step: 1 })),
        field('Drainage threshold (km²)', S.numberInput(terrainArea(session),
          function (value) {
            session.areaKm2 = value === null ? null : S.clamp(value, 0.05, 100);
            retraceTerrain(session);
            render();
          }, { min: 0.05, max: 100, step: 0.05 }),
        'A drainage line starts where more than this drains to a cell. A new threshold ' +
          'redraws the lines without analysing the ground again.'),
      ]),
      el('div.btn-row.mb-m', [
        button('Analyse the terrain', function () { runTerrain(false); }, {
          variant: 'primary',
          disabled: !session.files.length || waiting || refused || session.running,
        }),
      ]),
      session.running ? el('p.muted', 'Analysing the terrain. The bar at the top of the page ' +
        'shows how far it has got, and its Cancel stops it.') : null,
      /* Opened from file://, the page does the work itself and draws
       * nothing while the engine reads or analyses, so it says so before a
       * run is started; a press of Cancel is read only between the two. In
       * the browser's own words: the Python app always has its engine. */
      !session.running && engine.mode() === 'page'
        ? el('p.muted.terrain-page-only', 'This copy of the app has no background worker (' +
          engine.unavailable() + '), so the analysis will hold the page until it finishes.') : null,
      session.refusal ? el('div.callout.callout-bad.wrap-anywhere',
        el('p', session.refusal)) : null,
      session.read ? terrainReadNodes(session.read) : null,
      session.result ? terrainFigureNodes(session) : null,
      session.read ? terrainNotice(session.read) : null,
    ]));
  }

  /* --- the area a report should map ---------------------------------------
   *
   * Every report is about a place, so every report carries a map of it. A GPS
   * fix gives a point. Without one, the recorded chiefdom or district still
   * gives an area, and an area is what most of these maps are really asked
   * for: where in the country this is, and what the ground is like around it.
   * Only a project that records neither gets no map, and then the report says
   * so rather than leaving a gap.
   *
   * The window itself is the engine's C.areaWindow, a port of
   * groundwater.mapping.area_window held to it by the parity suite, so the
   * browser report and the report the desktop toolkit writes cover the same
   * ground at the same size. The page used to work it out with rules of its
   * own - the largest ring only, a district name compared as typed - and gave
   * Dema a window a third narrower than the Python's, and no map at all for
   * "Western Area" or "Port Loko District".
   */

  /* The site as every map marks it, or null where its position is not
   * recorded. */
  function siteMark() {
    var latlon = siteLatLon();
    return latlon ? { lon: latlon.lon, lat: latlon.lat, label: siteLabel() } : null;
  }

  /* Where the site is in the country: its district, the rivers, the roads and
   * the towns. The Site page and every report carry this one. */
  function locatorNode() {
    var site = store.get('site') || {}, home = C.homeDistrict(site, siteLatLon());
    return charts.siteMap({
      title: site.community ? 'Location map - ' + site.community +
        (home.name ? ', ' + home.name + (home.districts.length > 1 ? '' : ' District') : '')
        : 'Administrative map of Sierra Leone',
      site: siteMark(), home: home,
    });
  }

  /* The geology or the aquifers of an area window, or of the country without
   * one. */
  function unitMapNode(kind, window_) {
    return charts.thematicMap({ kind: kind, window: window_, site: siteMark(),
      district: (store.get('site') || {}).district || '' });
  }

  /* The study area map for the Site page and the reports. Everything it
   * needs is already in the page: the window the local maps use, the
   * bundled boundary layers, the soundings and any water points loaded. */
  /* `surveyOnly` draws the figure the geophysical report carries: the
   * soundings and the star, and nothing else. reporting/geophysical.py builds
   * its own overlay from the soundings alone and passes mark_site=False, on
   * the reasoning that a siting map must carry one unmistakable marker - the
   * recommended point. The page's own map still shows the site and any water
   * points that have been looked up; the report's did too, so an operator who
   * had run the Water points page got up to forty of them scattered over
   * Figure 1 of a survey report. */
  function studyAreaNode(options) {
    var surveyOnly = (options || {}).surveyOnly;
    var window_ = areaWindow(store.get('site.mapRadiusKm', 40));
    if (!window_) return null;
    var points = [], mark = null;
    /* two points the ranking cannot separate get no star between them, as on
     * the drill-target map: the report's text calls them indistinguishable */
    var tie = surveyTie(derived.interpretations);
    (derived.interpretations || []).forEach(function (interp) {
      var pos = soundingLatLon(interp);
      if (pos) {
        points.push({ lat: pos.lat, lon: pos.lon, label: interp.sounding_id,
          kind: interp.rank === 1 && !tie ? 'recommended point' : 'VES point' });
      }
    });
    /* the site marker, unless it would sit on a sounding: a siting survey's
     * "site" is the first sounding's position, and a marker drawn over it
     * read as "drill here" on whichever peg was first on the sheet */
    var onASounding = points.some(function (p) {
      return Math.abs(p.lat - window_.lat) < 1e-6 && Math.abs(p.lon - window_.lon) < 1e-6;
    });
    if (window_.exact && !onASounding && !surveyOnly) {
      /* once there is a drilling log the site is a borehole, and is marked as
       * one */
      if (derived.log) points.push(Object.assign({ kind: 'borehole' }, siteMark()));
      else mark = siteMark();
    }
    if (!surveyOnly) points = points.concat(waterPointMarks(window_));
    return charts.studyAreaMap({ window: window_, points: points, site: mark });
  }

  /* Whether a map carries the thumbnail of the country, for its caption: it is
   * left out where points lie in every corner. */
  function hasInset(map) { return !!map && !!map.querySelector('[data-furniture="inset"]'); }

  /* Whose data is on a study area map, for its caption: one full of points can
   * be without any border and any name from the boundaries. */
  function studyAreaSources(map) {
    return map && map.getAttribute('data-boundaries') === 'none' ? C.phrase('maps.caption_sources_no_boundary')
      : C.phrase('maps.caption_sources');
  }

  /* The water points the Water points page loaded, as the study area map marks
   * them: the nearest to a position, at most WATER_POINTS_MARKED of them. The
   * first of the file were marked, and a file for the whole country begins
   * with points from anywhere in it: a site with hundreds around it was drawn
   * with two. reporting/desk_study.py _marks. */
  var WATER_POINTS_MARKED = 40;

  function waterPointMarks(at) {
    if (!derived.waterPoints || !at) return [];
    return C.pointsWithin(derived.waterPoints, at.lat, at.lon, Infinity).slice(0, WATER_POINTS_MARKED)
      .map(function (wp) { return { lat: wp.lat, lon: wp.lon, kind: 'water point' }; });
  }

  /* The survey's one tie, as reporting/geophysical.py computes it once for the
   * whole document: rankingTie() over the scorecard, on the project's own
   * ranking_tie_points. The study-area map, the drill-target map and their
   * captions all read it, where each map used to decide it again. */
  function surveyTie(interpretations) {
    if (!interpretations || !interpretations.length) return false;
    var ves = config().ves;
    return C.rankingTie(C.assessSiting(interpretations, ves),
      ves.ranking_tie_points) !== '';
  }

  /* A sounding carries its own position, which is not always the site's:
   * a traverse is a line of pegs, and the map is the only place that shows
   * which end of it the drill target sits at. */
  function soundingLatLon(interp) {
    if (interp.site_easting == null || interp.site_northing == null) return null;
    /* the sounding's own zone, read off its easting as the engine reads it:
     * a survey on the 28N/29N boundary records soundings in both zones, and
     * the project's one zone put the other zone's pegs 660 km away */
    var zone = C.inferZoneForSierraLeone(interp.site_easting);
    var pair = C.utmToGeographic(interp.site_easting, interp.site_northing, zone);
    return { lat: pair.lat, lon: pair.lon };
  }

  function areaWindow(radiusKm) {
    return C.areaWindow(store.get('site') || {}, siteLatLon(),
      radiusKm || store.get('site.mapRadiusKm', 40));
  }

  /* The sentence placing the site: area_map_note, in the engine. */
  function areaNote() {
    return C.areaMapNote(store.get('site') || {}, siteLatLon());
  }

  /* The figures themselves, rasterised for the .docx: the area at a scale
   * where its distances can be read, then where in the country it is.
   * `detail` adds the aquifer and geological setting. `marks` are the points
   * on the first map; null leaves it out, for the survey report, which opens
   * on its own. */
  async function areaFigures(detail, marks) {
    var geo = mapLayers(), window_ = areaWindow();
    if (!geo.adminBoundaries || !window_) return [];
    var out = [];
    /* a site off the bundled ground has its location map alone, which says
     * that the position is outside the country */
    async function add(node, caption) {
      if (node) out.push({ image: await charts.toPng(node), caption: caption, widthCm: 14 });
    }
    if (marks !== null) {
      var study = charts.studyAreaMap({
        window: window_, points: marks || [], site: window_.exact ? siteMark() : null });
      await add(study, 'Study area at ' + window_.label +
        (hasInset(study) ? ', with its location in Sierra Leone inset. ' : '. ') +
        studyAreaSources(study));
    }
    await add(locatorNode(), 'Location of ' + window_.label + '. ' + C.phrase('maps.caption_sources'));
    if (!detail) return out;

    if (geo.hydrogeology) {
      await add(unitMapNode('aquifer', window_), 'Aquifer type and productivity around ' + window_.label +
        ', from the BGS Africa Groundwater Atlas country map (CC BY-SA 4.0).');
    }
    if (geo.geology) {
      await add(unitMapNode('geology', window_), 'Geological setting around ' + window_.label +
        ', from the USGS Geologic Map of Africa (1:5,000,000).');
    }
    return out;
  }

  /* The same locator, for a document whose subject is an asset rather than
   * the project currently loaded. */
  function siteLikeFromAsset(asset) {
    return {
      community: asset.community || '', chiefdom: asset.chiefdom || '',
      district: asset.district || '', easting: asset.easting,
      northing: asset.northing, utm_zone: asset.utm_zone,
    };
  }

  function areaNoteFor(asset) {
    return withSite(siteLikeFromAsset(asset), areaNote);
  }


  async function areaFiguresFor(asset) {
    return await withSite(siteLikeFromAsset(asset), function () {
      return areaFigures(false);
    });
  }

  /* Run `fn` as though `site` were the loaded project's site, and put the
   * real one back afterwards whatever happens - including when `fn` is async
   * and the substitution has to outlive the call that started it. The
   * locator helpers read the store, which is the right default and the wrong
   * one for an asset drawn from the registry rather than from the open
   * project. */
  async function withSite(site, fn) {
    var previous = store.get('site');
    var merged = Object.assign({}, previous);
    Object.keys(site).forEach(function (key) { merged[key] = site[key]; });
    store.set('site', merged);
    try {
      return await fn();
    } finally {
      store.set('site', previous);
    }
  }

  function districtOf(chiefdom) {
    if (!chiefdom) return '';
    return (C.loadChiefdomDistrict() || {})[chiefdom] || '';
  }

  /* Human-readable coordinates with correct hemisphere letters. Sierra Leone
   * is in the western hemisphere, so longitudes are negative and must read
   * 'W', not 'E'. */
  function fmtLatLon(lat, lon) {
    return C.pyFixed(Math.abs(lat), 4) + ' ' + (lat >= 0 ? 'N' : 'S') + ', ' +
      C.pyFixed(Math.abs(lon), 4) + ' ' + (lon >= 0 ? 'E' : 'W');
  }

  /* The district the sheet states, judged against the district the boundary
   * polygons put the coordinates in: the browser's share of
   * check_site_consistency, which is not otherwise ported here.
   *
   * The stated name is read with the engine's matchDistrict rather than
   * compared as a string, so "Western Area" is the region it names - a site
   * in either of its two districts satisfies it - instead of a mismatch with
   * both of them, and a name that could be two districts is refused and says
   * which two rather than being silently taken for one of them (ROADMAP
   * data-ingestion-5). The sentences are the ones the Python check writes, so
   * a sheet read in the browser and the same sheet read by the toolkit say
   * the same thing about it. */
  function districtNote(site, latlon) {
    var stated = (site && site.district) || '';
    /* a position outside the country is said once, as the Python check says
     * it, and not judged against any district as well */
    if (!stated || !latlon || latlon.outside) return '';
    var matched = C.matchDistrict(stated);
    var resolved = matched[0], candidates = matched[1];
    if (!resolved.length) {
      if (candidates.length > 1) {
        return "District '" + stated + "' could be " + C.orList(candidates) +
          '; it is not read as any of them. Write the district out in full.';
      }
      return "District '" + stated + "' is not a recognised Sierra Leone " +
        'district name, so the coordinates were not checked against it.';
    }
    var where = fmtLatLon(latlon.lat, latlon.lon);
    var found = latlon.chiefdom ? districtOf(latlon.chiefdom) : '';
    if (!found) {
      /* The chiefdom polygons are the only lookup in both engines: a point
       * no chiefdom holds, and none is within the drawing error of, is a
       * point neither engine can place. */
      return 'The boundary polygons place the coordinates (' + where +
        ") in no district, so district '" + stated + "' could not be checked " +
        'against them; the point may be offshore, over the border, or in a ' +
        'gap between the boundaries.';
    }
    if (resolved.indexOf(found) >= 0) return '';
    /* a point just over the drawn line is not a wrong district: the line is
     * only drawn to DISTRICT_EDGE_TOLERANCE_M, and a site on a border can
     * fall either side of it without anybody having written anything wrong */
    if (C.nearDistricts(latlon.lat, latlon.lon, resolved, polygons())) return '';
    return "Stated district '" + stated + "' does not contain the " +
      'coordinates (' + where + '), which fall in ' + latlon.chiefdom +
      ' chiefdom, ' + found + ' district. Verify against the field notes.';
  }

  function chiefdomAt(lat, lon) {
    try {
      return C.chiefdomOfPoint(lat, lon, polygons());
    } catch (e) { return ''; }
  }

  var _polys = null;
  function polygons() {
    /* not kept while empty: the layers may not have arrived yet */
    if (!_polys && C.geoLayers()) _polys = C.loadPolygons();
    return _polys || [];
  }

  /* The bundled map layers, which render() has loaded before drawing any
   * page that reads them; see FIRST_SCREEN. */
  function mapLayers() {
    return C.geoLayers() || {};
  }

  /* WGS84 inverse transverse Mercator, northern hemisphere. */
  /* One implementation of the projection, in the engine, so the map, the
   * report and the coverage join can never place the same borehole in two
   * places. */
  function utmToLatLon(easting, northing, zone) {
    return C.utmToGeographic(easting, northing, zone);
  }

  /* --- geophysics ----------------------------------------------------------- */

  PAGES.ves = function () {
    var nodes = [
      pageHead('Geophysics (VES)', 'Vertical electrical soundings inverted to ' +
        'layered earth models, interpreted for the crystalline basement, and ' +
        'ranked into a drilling preference table.'),
      card('Sounding data', [
        uploadZone('ves', 'VES field data (.xlsx)',
          'One worksheet per sounding: AB/2, MN and apparent resistivity'),
        derived.soundings ? el('p.muted', derived.soundings.length + ' ' +
          S.plural(derived.soundings.length, 'sounding') + ' read: ' +
          derived.soundings.map(function (s) { return s.sounding_id; }).join(', ')) : null,
      ], {
        actions: derived.soundings ? [
          button('Re-run inversion', function () { invertAndShow(false); },
            { variant: 'ghost' }),
          derived.inversions && derived.inversions.length && !working('range')
            ? button('Sample the range of models', function () { sampleRanges(); }, {
              variant: 'ghost',
              title: 'Sample the models that fit each sounding about as well as ' +
                'its best fit, for the P10 to P90 of basement, the weathered zone ' +
                'and the drilling depth; a few seconds a sounding',
            }) : null,
        ] : null,
      }),
    ];

    if (!derived.soundings || !derived.soundings.length) {
      nodes.push(S.empty('No sounding loaded yet. Upload a VES workbook, or ' +
        'load the Rokel sample from the Overview page.',
        button('Overview', function () { goto('overview'); }, { variant: 'ghost' })));
      return nodes;
    }

    var allFlags = [];
    derived.soundings.forEach(function (s) {
      (s.flags || []).forEach(function (f) {
        allFlags.push({ level: f.level, message: f.message, detail: f.context });
      });
    });
    if (allFlags.length) nodes.push(card('Data checks', [S.checkList(allFlags)]));

    if (!derived.inversions || !derived.inversions.length) {
      nodes.push(working('invert')
        ? S.empty('Inverting the soundings. Their models appear here when the ' +
          'inversion finishes; the bar above shows how far it has got, and the ' +
          'rest of the workspace can be used meanwhile.')
        : S.empty('The soundings are loaded but not yet inverted.',
          button('Invert now', function () { invertAndShow(true); })));
      return nodes;
    }

    /* A sounding that would not invert is only ever announced by a toast, which
     * is gone by the time anyone reads the page. Say on the page which ones are
     * missing: a survey reported on four soundings when five were shot is a
     * different survey, and the reader cannot tell from the figures alone. */
    var interpretedIds = derived.interpretations.map(function (interp) {
      return interp.sounding_id;
    });
    var uninterpreted = (derived.soundings || []).filter(function (sounding) {
      return interpretedIds.indexOf(sounding.sounding_id) < 0;
    });
    if (uninterpreted.length) {
      nodes.push(el('div.callout.callout-warn', [
        el('p', el('strong', uninterpreted.length + ' ' +
          S.plural(uninterpreted.length, 'sounding') + ' could not be interpreted')),
        el('p', S.joinList(uninterpreted.map(function (s2) { return s2.sounding_id; })) +
          '. Nothing below is drawn from ' +
          (uninterpreted.length === 1 ? 'it' : 'them') + ', and the geophysical ' +
          'report will not carry ' + (uninterpreted.length === 1 ? 'it' : 'them') +
          '. Check the readings on the field sheet and reload.'),
      ]));
    }

    /* The id comes off the interpretation, not out of derived.soundings by the
     * same index. A sounding that will not invert is not pushed to either list,
     * so the lists are shorter than the soundings and every index past the
     * failure points at the wrong sounding: the next sounding's curve, model
     * and interpretation appear under the failed one's name, and the last
     * sounding disappears. An inversion and its interpretation are pushed
     * together, so reading the name off the interpretation cannot drift. */
    derived.inversions.forEach(function (result, i) {
      var interp = derived.interpretations[i];
      var soundingId = interp.sounding_id;
      var range = rangeFor(result);
      var curve = charts.vesCurve(result, { fan: range ? range.fan_curves : null,
        sounding: derived.soundings.find(function (s) { return s.sounding_id === soundingId; }) });
      /* the depth every figure of this model is drawn to, the report's too */
      var model = charts.layeredModel(result.model, {
        maxDepth: C.modelDepthM(result.model, interp.investigation_depth_m),
        investigationDepth: interp.investigation_depth_m, interpretation: interp,
        /* the fan and the drilling depth's band, as the report draws them */
        fan: range ? range.fan : null, drillBand: C.drillingDepthBand(range),
      });
      /* two layers have no letter, and the sentence that says what they mean
       * is too long for a heading: it stands in the text below */
      nodes.push(card(soundingId + ' — ' + (interp.curve_type.indexOf('2-layer') === 0
        ? 'two layers' : C.describeCurveType(interp.curve_type).split(';')[0]), [
        S.statRow([
          S.stat('Fit error', result.fit_error_percent.toFixed(1) + '%',
            result.model.n_layers + ' layers, ' + result.n_iterations + ' iterations'),
          S.stat('Depth to bedrock', interp.depth_to_basement_m !== null
            ? C.fmtNum(interp.depth_to_basement_m) + ' m' : 'not resolved'),
          S.stat('Aquifer thickness', C.fmtNum(interp.aquifer_thickness_m) + ' m',
            interp.water_zones.length + ' ' +
            S.plural(interp.water_zones.length, 'zone')),
          S.stat('Max drilling depth', C.drillingDepthText(interp),
            interp.basement_not_resolved
              ? 'a minimum: the zone continues below the depth of investigation'
              : 'capped at the depth of investigation'),
          S.stat('Protective capacity', interp.protective_capacity,
            'S = ' + C.fmtNum(interp.protective_conductance_s, 3) + ' S'),
        ]),
        el('div.split.split-figure', [
          charts.figure(curve, 'Sounding curve for ' + soundingId, {
            filename: 'ves_' + S.slug(soundingId),
            table: function () {
              return S.table([
                { key: 'ab2',
                  label: String(result.array_type || '').indexOf('wenner') === 0
                    ? 'a (m)' : 'AB/2 (m)',
                  align: 'right' },
                { key: 'obs', label: 'Measured (Ω·m)', align: 'right' },
                { key: 'calc', label: 'Model (Ω·m)', align: 'right' },
              ], result.ab2.map(function (v, k) {
                return {
                  ab2: S.sig(v, 4), obs: S.sig(result.rho_obs[k], 4),
                  calc: S.sig(result.rho_calc[k], 4),
                };
              }));
            },
          }),
          charts.figure(model, 'Layered model for ' + soundingId,
            { filename: 'model_' + S.slug(soundingId) }),
        ]),
        S.table([
          { key: 'number', label: 'Layer' },
          { key: 'rho', label: 'Resistivity (Ω·m)', align: 'right',
            format: function (v, row) {
              return C.fmtNum(row.rho, 4) +
                (row.factor ? '  ×/÷ ' + row.factor.toFixed(1) : '');
            } },
          { key: 'thickness_m', label: 'Thickness (m)', align: 'right',
            format: function (v) { return v === null ? '—' : C.fmtNum(v); } },
          { key: 'top_m', label: 'Top (m)', align: 'right',
            format: function (v) { return C.fmtNum(v); } },
          { key: 'bottom_m', label: 'Bottom (m)', align: 'right',
            format: function (v) { return isFinite(v) ? C.fmtNum(v) : '—'; } },
          { key: 'unit', label: 'Interpretation' },
        ], interp.layers.map(function (layer, k) {
          return Object.assign({}, layer, {
            factor: result.rho_uncertainty_factor ? result.rho_uncertainty_factor[k] : null,
          });
        }), {
          rowClass: function (row) { return row.water_bearing ? 'row-ok' : ''; },
        }),
        el('p', interp.narrative),
        /* the range beside the best fit, never in place of it */
        range ? el('div.callout.callout-info', [
          el('p', el('strong', 'Range of models that fit')),
          el('p', C.modelRangeText(range).join(' ')),
          S.table(['', 'P10', 'P50', 'P90'], C.modelRangeRows(range)),
          el('p.muted', C.modelRangeCaption(range)),
        ]) : null,
        result.rho_uncertainty_factor ? el('p.muted',
          'The ×/÷ figures are the one-sigma multiplicative uncertainty on each ' +
          'resistivity: a factor near 1 is well resolved, a large one marks the ' +
          'equivalence that makes resistivity models non-unique.') : null,
      ]));
      /* #/ves/<sounding> opens on this card */
      itemNode(soundingId, nodes[nodes.length - 1]);
    });

    var preferenceRows = C.drillingPreferenceTable(derived.interpretations,
      store.get('ves.preferredOrder'));
    nodes.push(card('Drilling preference', [
      S.table([
        { key: 'No.', label: 'No.' },
        { key: 'VES Point', label: 'VES point' },
        { key: 'Possible Water Zones (m)', label: 'Possible water zones (m)' },
        { key: 'Max Drilling Depth (m)', label: 'Max depth' },
        { key: 'Ranking', label: 'Ranking' },
      ], preferenceRows, {
        rowClass: function (row) { return row.Ranking === '1st' ? 'row-ok' : ''; },
      }),
      el('p.muted', 'Ranking follows the suitability score: thickness of the ' +
        'interpreted water bearing zones, weighted towards resistivities in the ' +
        'productive window. Where sites score close together the choice is a ' +
        'professional judgment call — set the order explicitly below.'),
      field('Preferred order (most preferred first, comma separated)',
        S.textInput((store.get('ves.preferredOrder') || []).join(', '),
          function (value) {
            store.set('ves.preferredOrder', value.split(',')
              .map(function (s) { return s.trim(); }).filter(Boolean));
            C.rankInterpretations(derived.interpretations, store.get('ves.preferredOrder'),
              config().ves);
            render();
          })),
    ]));

    var suitability = C.assessSiting(derived.interpretations, config().ves);
    /* the chance of a working borehole beside the score (PLAN.md step 3.3),
     * paired with its row by position: two points can share an id */
    var odds = surveyOdds();
    suitability = suitability.map(function (s) {
      return Object.assign({}, s, { odds: odds[s.index] ? C.oddsShort(odds[s.index]) : '' });
    });
    var best = suitability[0];
    /* the map the report prints, framed on the survey's own points */
    var target = suitabilityMapNode(derived.interpretations);
    if (best) nodes.push(card('Drill-target suitability', [
      el('p.muted', 'A transparent 0-100 score per point, combining the ' +
        'interpreted aquifer thickness, how central the water-zone resistivity ' +
        'sits in the productive window, the weathered profile and any fracture ' +
        'at the basement contact. The weights are a defensible default, not a ' +
        'calibrated model: as real drilling outcomes accumulate they can be ' +
        'replaced by a fitted one.'),
      el('div.callout.callout-ok', [
        el('p', el('strong', 'Recommended drill target: ' + best.sounding_id +
          ' (' + best.suitability.toFixed(0) + '/100, ' + best.grade + ')')),
        el('p', best.rationale),
      ]),
      S.table([
        { key: 'rank', label: 'Rank', align: 'right' },
        { key: 'sounding_id', label: 'Point' },
        { key: 'suitability', label: 'Suitability', align: 'right',
          format: function (v) { return v.toFixed(0) + '/100'; } },
        { key: 'odds', label: C.phrase('odds.col_short') },
        { key: 'grade', label: 'Grade' },
        { key: 'rationale', label: 'Why' },
      ], suitability, {
        rowClass: function (row) { return row.rank === 1 ? 'row-ok' : ''; },
      }),
      el('h3', C.phrase('odds.heading')),
      el('p.muted', [C.phrase('odds.lead')].concat(odds[best.index]
        ? C.oddsBasisText(odds[best.index]) : []).join(' ')),
      el('div.odds-points', suitability.map(function (s) {
        var o = odds[s.index];
        if (!o) return null;
        return el('div.odds-point', [
          el('p', [el('strong', s.sounding_id + ': '), C.oddsPointText(o).join(' ')]),
          S.table(C.oddsHeader(), C.oddsRows(o)),
          el('p.muted', C.oddsTableCaption(o)),
        ]);
      }).filter(Boolean)),
      /* what one more measurement at the first-ranked point is worth
       * (PLAN.md step 3.5), once the cost has been estimated */
      el('h3', C.phrase('measurement.heading')),
      el('div.measurements', (function () {
        var costed = costSpreads();
        return costed ? measurementNodes(surveyMeasurements(costed.single))
          : [el('p.muted', [C.phrase('measurement.lead'),
            C.phrase('measurement.no_cost')].join(' '))];
      })()),
      target ? charts.figure(target.svg, target.caption, { filename: 'suitability_map' })
        : el('p.muted', 'Add GPS coordinates to the VES points to draw the ' +
          'drill-target map.'),
    ]));

    nodes.push(ledgerCard());

    nodes.push(reportCard('Geophysical survey report', 'geophysical',
      'Introduction, geology, field work, per-sounding interpretation, the ranked ' +
      'preference table, conclusions and the limitations of the method.'));

    nodes.push(nextStep('With a target chosen, set out the borehole construction.',
      'Borehole design', 'design'));
    return nodes;
  };

  /* --- borehole design ------------------------------------------------------ */

  PAGES.design = function () {
    var custom = store.get('design');
    var interp = bestInterpretation();
    var nodes = [
      pageHead('Borehole design', 'Screens against the aquifer and below the ' +
        'static level, plain casing, a sump, gravel pack, backfill and a cement ' +
        'sanitary seal — assembled by the rules in Settings and drawn to scale. ' +
        'When the log records the screens installed, the drawing is an as-built ' +
        'record instead of a design.'),
    ];

    var logged = derived.log && derived.log.total_depth_m;
    var suggestedDepth = logged || (interp && interp.max_drilling_depth_m) || null;
    var typedDepth = custom.totalDepth !== null && custom.totalDepth !== undefined;
    var limits = C.designDepthLimits(config().design);

    nodes.push(card('Design inputs', [
      el('div.field-row', [
        field('Total depth (m)', S.numberInput(
          typedDepth ? custom.totalDepth : suggestedDepth,
          function (v) { setDesign({ totalDepth: v }); render(); },
          { min: limits[0], max: limits[1] }),
          typedDepth && suggestedDepth && custom.totalDepth !== suggestedDepth
            ? 'typed, ' + (logged ? 'the drilling log says ' : 'the survey recommends ') +
              C.formatG(suggestedDepth) + ' m'
            : (logged ? 'from the drilling log'
              : (interp ? 'from the VES recommendation' : 'enter the drilled depth'))),
        field('Static water level (m)', S.numberInput(
          derived.test ? derived.test.static_water_level_m : null,
          function () {}, { disabled: true }),
          'from the pumping test sheet'),
        field('Pump intake (m)', S.numberInput(
          custom.pumpIntake !== null && custom.pumpIntake !== undefined
            ? custom.pumpIntake : recommendedIntake()[0],
          function (v) { setDesign({ pumpIntake: v }); render(); }),
          S.isNum(custom.pumpIntake) && S.isNum(recommendedIntake()[0]) &&
            custom.pumpIntake !== recommendedIntake()[0]
            ? 'typed, the recommendation is ' + C.formatG(recommendedIntake()[0]) + ' m'
            : 'from the yield recommendation unless overridden'),
      ]),
      uploadZone('drilling', 'Drilling log (.xlsx)',
        'Optional — screens follow the logged water strikes when present'),
    ]));

    if (!derived.design) {
      nodes.push(S.empty(derived.designNote || 'A total depth is needed before a design can be ' +
        'assembled — from a drilling log, a VES interpretation, or typed above.'));
      /* the hole has been drilled all the same, and its record is reported */
      if (derived.log) nodes.push(completionCard(null));
      return nodes;
    }

    var design = derived.design;
    /* What the design is drawn and described in follows the table of screens.
     * The table itself stays: a new one would take the box away from under
     * the hand that is typing in it. */
    var drawn = el('div'), report = el('div');
    function drawDesign() {
      S.append(S.clear(drawn), constructionCards());
      S.append(S.clear(report), completionCard(derived.design));
    }
    drawDesign();
    nodes.push(drawn);

    var placement = card('Screen placement', [
      el('p.muted', 'Screens are placed automatically against the water strikes ' +
        'in the drilling log, the aquifer intervals in the lithology, or the ' +
        'low resistivity zones of the VES interpretation. Override them here ' +
        'when the driller\'s judgement on site differs; an analyst-placed ' +
        'screen is validated by exactly the same checks.'),
      S.editableTable([
        { key: 'top', label: 'Top (m)', type: 'number' },
        { key: 'bottom', label: 'Bottom (m)', type: 'number' },
      ], (custom.screens && design.placed_by === 'analyst'
        /* the store holds [top, bottom] pairs, which is what the engine and
         * the Depth Spine both write; the table reads named columns, and
         * feeding it the raw pairs rendered every edited screen blank and
         * then wiped it on the next keystroke */
        ? custom.screens.map(function (pair) {
          return { top: pair[0], bottom: pair[1] };
        })
        : design.screens.map(function (s) {
          return { top: s.top_m, bottom: s.bottom_m };
        })), function (rows) {
        var screens = rows.filter(function (r) {
          return S.isNum(r.top) && S.isNum(r.bottom) && r.bottom > r.top;
        }).map(function (r) { return [r.top, r.bottom]; });
        setDesign({ screens: screens.length ? screens : null });
        if (derived.design) keepInPlace(function () { return placement; }, drawDesign);
        else render();
      }, { addLabel: '+ Add screen interval' }),
      button('Reset to automatic placement', function () {
        setDesign({ screens: null }); render();
      }, { variant: 'ghost' }),
    ]);
    nodes.push(placement);

    nodes.push(report);
    nodes.push(nextStep('Next, analyse the pumping test to get a yield.',
      'Pumping test', 'pumping'));
    return nodes;
  };

  /* Draw the page again, or some of it, and leave the part the hand is on
   * where it stands in the window: what is above it comes back longer or
   * shorter, and a browser may lose its place on the way. `find` finds the
   * part, before and after. */
  function keepInPlace(find, redraw) {
    var part = find(), stood = part && part.getBoundingClientRect().top;
    redraw();
    part = part && find();
    if (!part) return;
    var shift = part.getBoundingClientRect().top - stood;
    /* the main pane is the scroll container on a wide screen and the page is
     * on a narrow one: only one of them can move */
    $('#main').scrollBy({ top: shift, behavior: 'instant' });
    global.scrollBy({ top: shift, behavior: 'instant' });
  }

  /* The design as it is now: what it holds, drawn and in words. */
  function constructionCards() {
    var nodes = [];
    var design = derived.design;
    /* The drawing is an as-built record only when the log records the
     * screens the crew set (design.as_built); otherwise the rules generated
     * it from the log and the page says so instead of calling it as-built.
     * The diameters, the annular fill and the pump intake are read off the
     * design object: the drilled diameter is the log's where it records one,
     * the fill follows the annulus (a 19 mm annulus carries no gravel pack)
     * and the intake may have been moved out of a screen into plain casing. */
    var drawingTitle = design.as_built ? 'As-built borehole record'
      : 'Borehole construction design';
    var diameterLogged = !!(derived.log && (derived.log.intervals || []).some(
      function (iv) { return iv.bit_diameter_in; }));
    var hasIntake = design.pump_intake_m !== null && design.pump_intake_m !== undefined;
    nodes.push(card(design.as_built ? 'Construction (as built)' : 'Construction', [
      S.statRow([
        S.stat('Total depth', C.fmtNum(design.total_depth_m) + ' m'),
        S.stat(design.as_built ? 'Screen (as installed)' : 'Screen',
          C.fmtNum(design.total_screen_length_m) + ' m',
          design.screens.length + ' ' +
          S.plural(design.screens.length, 'section') + ', slot ' +
          C.fmtNum(design.screen_slot_mm) + ' mm'),
        S.stat('Casing', C.formatG(design.casing_diameter_in) + '" ' +
          design.casing_material,
          'in a ' + C.formatG(design.borehole_diameter_in) + '" hole' +
          (diameterLogged ? ' as logged' : '')),
        S.stat('Annular fill', C.formatG(design.gravel_pack[0]) + '–' +
          C.formatG(design.gravel_pack[1]) + ' m', design.annular_fill_label),
        hasIntake ? S.stat('Pump intake', C.formatG(design.pump_intake_m) + ' m',
          'below the top of the casing' +
          (design.pump_intake_by === 'analyst' ? ', set by the analyst' : '')) : null,
      ].filter(Boolean)),
      /* every flag the design raised, warnings and errors included: the thin
       * annulus and the moved pump intake used to reach no page */
      design.flags.length ? flagList(design.flags) : null,
      designFigure(design, drawingTitle),
      el('p.muted', design.construction_note),
      el('div.split', [
        el('div', S.table([
          { key: '0', label: 'Item' }, { key: '1', label: 'Detail' },
        ], C.designSummaryRows(design).map(function (row) {
          return { 0: row[0], 1: row[1] };
        }))),
        el('div', [
          el('h4', 'Design basis'),
          el('ul', design.design_basis.map(function (b) { return el('li', b); })),
        ]),
      ]),
    ]));

    var risingMain = risingMainCard(design);
    if (risingMain) nodes.push(risingMain);
    return nodes;
  }

  function completionCard(design) {
    return reportCard('Borehole completion report', 'completion',
      'Introduction, methodology, drilling record, the borehole log table and ' +
      (!design ? 'the recommendations. The construction is left out: no design is made of this hole.'
        : design.as_built ? 'the as-built construction.' : 'the construction design.'));
  }

  /* The drawing, across the whole card: it is a sheet of a drilling report,
   * and in half a card its words could not be read. A phone shows it at a
   * size that can be read and lets it scroll sideways. */
  function designFigure(design, title) {
    var log = derived.log;
    var place = (log && log.site && log.site.community) || '';
    var figure = charts.figure(charts.boreholeDesign(design, log, {
      title: title + (place ? ' - ' + place : ''),
      header_pairs: log ? [['Borehole', log.borehole_ref], ['Method', log.drilling_method],
        ['Status', log.status]] : [],
      pump_type: store.get('handover.pumpType') || '',
    }), title, { filename: design.as_built ? 'as_built_record' : 'borehole_design' });
    var svg = figure.querySelector('svg');
    svg.style.minWidth = '600px';
    var scroller = el('div', { tabindex: '0', role: 'group', 'aria-label': title,
      style: { overflowX: 'auto', maxWidth: '900px', margin: '0 auto' } });
    svg.parentNode.insertBefore(scroller, svg);
    scroller.appendChild(svg);
    return figure;
  }

  /* What the design specifies for the rising main, how often it is inspected,
   * and why: the water quality sample's corrosivity indices and pH (PLAN.md
   * step 7.2, C.risingMainChoice). The Streamlit app's design page shows the
   * same card. */
  function risingMainCard(design) {
    var choice = design.rising_main;
    if (!choice) return null;
    return card('Rising main', [
      S.statRow([
        S.stat('Rising main', choice.material, choice.upgraded
          ? 'in place of the ' + choice.standard + ' one the handpump line includes'
          : 'the one the handpump line includes'),
        S.stat('Rising main inspection', 'every ' + C.formatG(choice.inspection_months) +
          ' months'),
      ]),
      /* aggressive water, or water nobody has analysed, is a warning */
      el('div.callout' + (choice.chemistry === 'not_aggressive' ? '.callout-ok'
        : '.callout-warn'), el('p', choice.statement)),
      el('p.muted', (choice.upgraded
        ? 'The Costing page prices it as a line extra over the handpump, over ' +
          'the pump intake depth (over the whole depth where no intake is ' +
          'known). ' : '') +
        'Load or change the sample on the Water quality page and the design ' +
        'follows it.'),
    ]);
  }

  /* --- depth spine ---------------------------------------------------------- */

  /* The sign-off layer, as a layer rather than a second application.
   *
   * Every stage produces one professional opinion. The toolkit recommends it,
   * a named person accepts or overrides it, and the decision travels into the
   * reports that carry the figure (C.signOffLines). The ledger lives in the
   * project state, so it is saved with the project and survives a refresh - a
   * signature that evaporated on reload would be worth nothing. */
  var SPINE_STAGES = [
    ['design', 'Design'], ['quality', 'Water quality'], ['costing', 'Costing & BoQ'],
  ];

  function spineLedger() { return store.get('spine.ledger') || {}; }

  /* Who signs: whoever was typed last. The project's supervisor is offered
   * until something is typed, and a box that was emptied signs nothing. */
  function spineSignatory() {
    var typed = store.get('spine.signatory');
    if (typed === null || typed === undefined) typed = store.get('site.supervisor');
    return String(typed || '').trim();
  }

  /* Whether a decision still belongs to the figures on the page. A new pumping
   * test, log, sample or rate changes what is recommended, or the design or the
   * bill behind it, and a signature made before it is of another one. */
  function decisionStands(record, view) {
    return !C.superseded(record, view.signOff[record.stage]);
  }

  function spineDecide(stage, record) {
    var ledger = Object.assign({}, spineLedger());
    if (record) ledger[stage] = record; else delete ledger[stage];
    store.set('spine.ledger', ledger);
    render();
  }

  function spineStamp() {
    return new Date().toISOString().slice(0, 16).replace('T', ' ');
  }

  /* Accepting is one press. Overriding costs a value and a reason, because the
   * override is the thing that ends up in front of the client with a name on
   * it. Either way a person puts their name to it. */
  function signOffCard(view, spec) {
    var record = spineLedger()[spec.stage] || null, said = view.signOff[spec.stage];
    if (record) {
      var accepted = record.status === 'accepted', changed = C.superseded(record, said);
      return card('Signed off', [
        el('div.callout' + (accepted && !changed ? '.callout-ok' : '.callout-warn'), [
          el('p', el('strong', (accepted ? 'Accepted' : 'Overridden') + ': ' + record.value)),
          el('p.muted', record.signatory + ' · ' + record.at + ' UTC' +
            (record.clean ? '' : ' · signed over an open flag')),
          accepted ? null : el('p', [
            el('span.muted', 'The toolkit recommended ' + record.recommended + '. '),
            record.reason,
          ]),
          changed ? el('p', 'The figures have changed since: the toolkit recommended ' +
            changed[0] + ' then and ' + changed[1] + ' now. Reopen the decision ' +
            'and sign again.') : null,
        ]),
        button('Reopen decision', function () { spineDecide(spec.stage, null); },
          { variant: 'ghost' }),
      ]);
    }
    function sign(decision) {
      var name = spineSignatory();
      if (!name) {
        S.toast('Enter who is signing first.', 'warn');
        return;
      }
      /* the figures on the page are of the design before a screen that the
       * keys have only just moved, and the signature would go with them */
      if (leaveKeys()) {
        S.toast('A screen was moved just now. The figures are those of the design with it: ' +
          'look at them, then sign.', 'warn');
        return;
      }
      store.set('spine.overriding', null);
      spineDecide(spec.stage, Object.assign({
        stage: spec.stage, recommended: said.recommended, signatory: name,
        at: spineStamp(), clean: spec.clean,
      }, said.detail ? { detail: said.detail } : {}, decision));
    }
    var overrideValue = { value: spec.overrideStart, reason: '' };
    var open = store.get('spine.overriding') === spec.stage;
    return card('Sign off', [
      el('p.muted', 'The decision is saved with the project and printed in ' + said.printedIn + '.' +
        (spec.clean ? '' : ' A check is still flagged.')),
      field('Signatory', S.textInput(spineSignatory(), function (value) {
        store.set('spine.signatory', value);
      }), 'Name and role. A decision needs one, and the reports print it.'),
      open ? el('div.section', [
        spec.overrideChoices
          ? field(spec.overrideLabel, S.selectInput(spec.overrideStart,
            spec.overrideChoices, function (value) { overrideValue.value = value; }))
          : field(spec.overrideLabel + ' (' + spec.overrideUnit + ')',
            S.numberInput(spec.overrideStart, function (value) {
              overrideValue.value = value;
            }, { step: spec.overrideStep || 0.01 })),
        field('Reason (required, and printed in the reports)',
          S.textInput('', function (value) { overrideValue.reason = value; })),
        el('div.btn-row', [
          button('Record override', function () {
            var reason = String(overrideValue.reason).trim();
            if (!spec.overrideChoices && !(S.isNum(overrideValue.value) && overrideValue.value >= 0)) {
              S.toast('Enter the value to sign.', 'warn');
              return;
            }
            if (!reason) {
              S.toast('An override needs a reason.', 'warn');
              return;
            }
            sign({
              status: 'overridden', reason: reason,
              value: spec.formatOverride
                ? spec.formatOverride(overrideValue.value) : String(overrideValue.value),
            });
          }),
          button('Cancel', function () {
            store.set('spine.overriding', null); render();
          }, { variant: 'ghost' }),
        ]),
      ]) : null,
      el('div.btn-row', [
        button('Accept ' + spec.what, function () {
          sign({ status: 'accepted', value: said.recommended });
        }),
        open ? null : button('Override…', function () {
          store.set('spine.overriding', spec.stage); render();
        }, { variant: 'ghost' }),
      ]),
    ]);
  }

  /* Where a page prints the yield recommendation's pump intake and the
   * borehole design has another, moved out of a screen into plain casing or
   * set by the analyst, say so: the design page, the drawing and the
   * completion and handover reports all print design.pump_intake_m. */
  function pumpIntakeMovedNote() {
    var design = derived.design;
    if (!design || !design.flags) return null;
    var moved = design.flags.filter(function (f) { return f.code === 'pump_intake_moved'; });
    var typed = design.pump_intake_by === 'analyst';
    if (!moved.length && !typed) return null;
    return el('div.callout', [
      el('p', typed ? 'The analyst has set the pump intake on the Borehole design page.' : moved[0].message),
      el('p.muted', 'The borehole design and the completion and handover reports ' +
        'print the intake at ' + C.formatG(design.pump_intake_m) + ' m.'),
    ]);
  }

  function flagList(flags, empty) {
    if (!flags || !flags.length) {
      return el('div.callout.callout-ok', el('p', empty));
    }
    return S.checkList(flags.map(function (f) {
      return {
        level: f.level, message: f.message,
        detail: f.code + (f.context ? ' · ' + f.context : ''),
      };
    }));
  }

  /* The screens where the analyst left them, or null for the generated ones. */
  function commitSpineScreens(screens) {
    var held = handleInUse();
    /* a move that still waits for the keys to rest does not come after this one */
    restKeys(null);
    setDesign({ screens: screens && screens.length
      ? screens.map(function (s) { return [s.top, s.base]; }) : null });
    keepInPlace(function () {
      var part = $('[data-edge]');
      return part && part.ownerSVGElement;
    }, render);
    if (!held || !derived.design) return;
    /* the designer joins two screens that touch, and the next one takes the
     * number of the second: the keyboard goes with the depth it was at */
    held.screen = derived.design.screens.findIndex(function (s) {
      return tenth(s.top_m) <= held.depth && held.depth <= tenth(s.bottom_m);
    });
    useHandle(held);
  }

  /* A handle is made anew with the drawing it is on. The one the keyboard was
   * on takes the focus back, or every press of an arrow key would be the last. */
  function handleInUse() {
    var at = document.activeElement, edge = at && at.getAttribute('data-edge');
    return edge ? { edge: edge, screen: Number(at.getAttribute('data-screen')),
      depth: tenth(Number(at.getAttribute('aria-valuenow'))) } : null;
  }
  function useHandle(held) {
    var handle = held && $('[data-screen="' + held.screen + '"][data-edge="' + held.edge + '"]');
    if (handle) handle.focus({ preventScroll: true });
  }

  /* A screen is placed to the tenth of a metre. */
  function tenth(depth) { return Math.round(depth * 10) / 10; }

  function sameDepths(a, b) {
    return a.length === b.length && a.every(function (s, i) {
      return tenth(s.top) === tenth(b[i].top) && tenth(s.base) === tenth(b[i].base);
    });
  }

  /* One screen moved by so many metres, by one edge or whole. A screen pushed
   * against the end of the hole keeps its length and stops there, and an edge
   * stops short of the other one. They are the rules of the desktop app's
   * section, in ui/depth-spine/src/components/useScreenDrag.ts: the same pull
   * leaves the same screens in both. */
  function moveScreen(screens, index, edge, by, limits) {
    return screens.map(function (s, i) {
      if (i !== index) return s;
      if (edge === 'top') {
        return { base: s.base,
          top: tenth(Math.min(Math.max(s.top + by, limits.top), s.base - limits.minLength)) };
      }
      if (edge === 'base') {
        return { top: s.top,
          base: tenth(Math.max(Math.min(s.base + by, limits.base), s.top + limits.minLength)) };
      }
      var slide = Math.min(Math.max(by, limits.top - s.top), limits.base - s.base);
      return { top: tenth(s.top + slide), base: tenth(s.base + slide) };
    });
  }

  /* How long after the last key press the screens count as left where they
   * are, and the move that waits for it. */
  var KEYS_REST_MS = 500, keysResting = 0, keysMove = null;

  function restKeys(move) {
    clearTimeout(keysResting);
    keysMove = move;
    if (move) keysResting = setTimeout(leaveKeys, KEYS_REST_MS);
  }

  /* Leave the screens where the keys have them, without waiting any longer.
   * True where the design is another one by it. */
  function leaveKeys() {
    var move = keysMove, design = derived.design;
    restKeys(null);
    if (move) move();
    return derived.design !== design;
  }

  /* Direct manipulation of the screened intervals. Moving a screen moves the
   * drawing alone, because a pointer has to feel attached to what it is
   * dragging; leaving it hands the intervals back to the engine, which re-runs
   * designBorehole and everything downstream. No hydrogeological rule is
   * applied here: the limits of moveScreen only keep the drawing sane while a
   * screen is in hand, and the real validation is the designer's.
   *
   * `holder` is the box the drawing stands in, and `draw` makes the drawing in
   * it anew with the screens it is given. */
  function attachScreenDrag(holder, view, draw) {
    var limits = view.section.screenLimits, log = derived.log;
    var placed = view.design.screens, drawn = placed;
    var pointer = null;

    /* the screen under an event, and whether it is held by an edge or whole */
    function partOf(event) {
      var edge = event.target.getAttribute('data-edge');
      return edge ? { screen: Number(event.target.getAttribute('data-screen')), edge: edge } : null;
    }
    function show(screens) {
      var held = handleInUse();
      drawn = screens;
      draw(screens);
      useHandle(held);
    }
    /* What was signed goes with the screens it was signed on, so a click, a
     * slip of the hand and a step that was taken back change nothing. Nor
     * does a move left once another project is open: it was of another hole. */
    function leave(screens) {
      if (derived.log !== log) return;
      if (sameDepths(screens, placed)) show(placed); else commitSpineScreens(screens);
    }

    /* A finger that lands on a screen moves it, and one that lands beside it
     * scrolls the page. A browser does not heed touch-action on the parts of
     * a drawing and would take the drag for a scroll after a few pixels, so
     * the touch is claimed as it starts, by a listener that may do so. Two
     * fingers zoom, and are left to the browser. */
    holder.addEventListener('touchstart', function (event) {
      if (event.cancelable && event.touches.length === 1 && partOf(event)) event.preventDefault();
    }, { passive: false });

    holder.addEventListener('pointerdown', function (event) {
      var part = partOf(event);
      /* the main button and the first finger, and one screen at a time */
      if (!part || pointer !== null || event.button !== 0 || !event.isPrimary) return;
      /* the SVG is scaled to its box, so client pixels become user units
       * through the rendered height before they become metres. A zero-height
       * box (hidden tab, mid-layout) would make that ratio infinite and send
       * the screen to the bottom of the hole on the first move. */
      var svg = event.target.ownerSVGElement;
      var rendered = svg.getBoundingClientRect().height;
      if (!(rendered > 0)) return;
      var metres = svg.spineScale.depthAt(svg.viewBox.baseVal.height / rendered);
      var from = drawn, startY = event.clientY;
      event.preventDefault();
      /* the drawing is made anew at every move, and what was taken hold of
       * with it: the pointer is held by the box, which stays */
      holder.setPointerCapture(event.pointerId);
      pointer = event.pointerId;
      restKeys(null);
      if (part.edge !== 'body') event.target.focus({ preventScroll: true });

      function move(e) {
        if (e.pointerId !== pointer) return;
        show(moveScreen(from, part.screen, part.edge, (e.clientY - startY) * metres, limits));
      }
      /* a drag the browser breaks off was not left anywhere */
      function end(e) {
        if (e.pointerId !== pointer) return;
        window.removeEventListener('pointermove', move);
        window.removeEventListener('pointerup', end);
        window.removeEventListener('pointercancel', end);
        pointer = null;
        leave(e.type === 'pointerup' ? drawn : from);
      }
      window.addEventListener('pointermove', move);
      window.addEventListener('pointerup', end);
      window.addEventListener('pointercancel', end);
    });

    /* A held key repeats, so the design is worked out once the keys rest and
     * not at every press. */
    holder.addEventListener('keydown', function (event) {
      var part = partOf(event), step = { ArrowUp: -1, ArrowDown: 1 }[event.key];
      if (!part || !step) return;
      event.preventDefault();
      if (pointer !== null) return;
      show(moveScreen(drawn, part.screen, part.edge, step * (event.shiftKey ? 1 : 0.1), limits));
      restKeys(function () { leave(drawn); });
    });
  }

  /* How far the section was slid sideways, where the page is narrower than
   * the drawing: the page is drawn again after every move. */
  var spineSlid = 0;

  PAGES.spine = function () {
    var head = pageHead('Depth Spine', 'The whole borehole on one depth axis: ' +
      'the cuttings log, the casing string and the water levels registered ' +
      'against the same ruler, with the screened intervals editable. ' +
      'Everything shown is computed here, by the same functions that write ' +
      'the reports.');

    if (!derived.log) {
      return [head, S.empty('Load a drilling log first — the spine is drawn ' +
        'from the logged hole.',
      el('div.btn-row', [
        button('Borehole design', function () { goto('design'); }),
        button('Overview', function () { goto('overview'); }, { variant: 'ghost' }),
      ]))];
    }

    if (!derived.design) {
      return [head, S.empty('There is no design of this hole to draw. ' +
        (derived.designNote || 'Its total depth is not known.'),
      el('div.btn-row', [button('Borehole design', function () { goto('design'); })]))];
    }

    var view, costing = costingTyped();
    try {
      view = C.buildSpineView({
        name: store.get('site.community') || 'Borehole',
        log: derived.log, analysis: derived.analysis,
        /* the project's design, the one every page and report draws */
        design: derived.design,
        assessment: derived.assessment, config: config(),
        mobilisationDistanceKm: costing.mobilisation_km,
        /* the same rates and percentages the Costing page uses: the spine's
         * price is the one a named person signs */
        costing: Object.assign({
          rates: costingRates(),
          wqSamples: costing.wq_samples,
          handpumps: costing.handpumps,
          overburdenM: overburdenFromData(),
        }, costingOptions()),
      });
    } catch (e) {
      return [head, el('div.callout.callout-bad', [
        el('p', el('strong', 'The spine could not be built.')),
        el('p', e.message),
      ])];
    }

    var stage = store.get('spine.stage', 'design');
    var stages = SPINE_STAGES.filter(function (s) {
      return s[0] !== 'quality' || view.quality;
    });
    if (!stages.some(function (s) { return s[0] === stage; })) stage = 'design';
    var ledger = spineLedger();
    var signed = stages.filter(function (s) {
      return ledger[s[0]] && decisionStands(ledger[s[0]], view);
    }).length;

    var nodes = [head, card('Stage', [
      el('div.chips', stages.map(function (s) {
        var record = ledger[s[0]];
        var ok = record && record.status === 'accepted' && decisionStands(record, view);
        return el('button.chip' + (stage === s[0] ? '.active' : ''), {
          type: 'button',
          onclick: function () { store.set('spine.stage', s[0]); render(); },
        }, [s[1], record ? ' ' : null,
          record ? S.badge(ok ? '✓' : '↺', ok ? 'ok' : 'warn') : null]);
      })),
      el('p.muted', signed + ' of ' + stages.length + ' stages signed. ' +
        (view.edited ? 'The design on this section is the analyst\'s, not the ' +
          'automatic placement.'
          : derived.design.as_built ? 'The screens are those recorded as installed on the drilling log.'
            : 'Screens are the automatic placement.')),
    ])];

    if (stage === 'design') nodes = nodes.concat(spineDesignStage(view));
    else if (stage === 'quality') nodes = nodes.concat(spineQualityStage(view));
    else nodes = nodes.concat(spineCostingStage(view));

    nodes.push(nextStep('Price the design on the section.', 'Costing & BoQ', 'costing'));
    return nodes;
  };

  function spineDesignStage(view) {
    var section = view.section, design = view.design, y = design.yield;
    var errors = design.flags.filter(function (f) { return f.level === 'error'; });
    /* the intake beside a design is the design's (section.levels.pumpIntake
     * is design.pump_intake_m): it may have moved the yield recommendation's
     * depth out of a screen into plain casing */
    var levels = section.levels || {};
    var intakeM = levels.pumpIntake !== null && levels.pumpIntake !== undefined
      ? levels.pumpIntake : y.pumpDepthM;
    var intakeMoved = intakeM !== y.pumpDepthM && y.pumpDepthM !== null &&
      y.pumpDepthM !== undefined;
    var clean = !errors.length &&
      design.flags.every(function (f) { return f.level === 'info'; });

    /* one holder redrawn in place, so a drag does not re-render the page. It
     * scrolls sideways where the page is narrower than the words need. */
    var holder = el('div', { style: { overflowX: 'auto', maxWidth: '1080px', margin: '0 auto' },
      onscroll: function () { spineSlid = holder.scrollLeft; } });
    function draw(screens) {
      var svg = charts.depthSpine(view, { screens: screens });
      svg.style.display = 'block';
      svg.style.minWidth = '880px';
      var figure = charts.figure(svg, 'The borehole on one depth axis.', { filename: 'depth_spine' });
      S.clear(holder);
      holder.appendChild(figure);
    }
    draw(design.screens);
    attachScreenDrag(holder, view, draw);
    /* it can be slid only once it is on the page, which is when this one has
     * been put together */
    Promise.resolve().then(function () { holder.scrollLeft = spineSlid; });

    return [
      card('The hole', [
        S.statRow([
          S.stat('Drilled', section.totalDepth.toFixed(1) + ' m'),
          S.stat('Water strikes', section.waterStrikes.length
            ? section.waterStrikes.map(function (s) { return C.formatG(s); }).join(', ') + ' m'
            : 'none'),
          S.stat('Screened', design.totalScreenM + ' m',
            design.screenShare + '% of the hole'),
          S.stat('Casing', section.casingDiameterIn + '″ ' + section.casingMaterial,
            'slot ' + section.slotMm + ' mm'),
        ]),
        holder,
        el('p.muted', 'Drag a screen or one of its handles, or focus a handle ' +
          'and use the arrow keys — 0.1 m a press, 1 m with Shift. On release ' +
          'the toolkit re-runs the design: the casing string, the annulus, the ' +
          'checks and the bill of quantities all come back from the engine, so ' +
          'nothing here is a second opinion. The Borehole design page and the ' +
          'completion report follow the same screens.'),
        view.edited ? button('Back to the generated design', function () {
          commitSpineScreens(null);
        }, { variant: 'ghost' }) : null,
      ]),

      card('Recommended safe yield', y.pending ? [
        el('div.callout.callout-warn', [
          el('p', el('strong', 'Pending')),
          el('p', y.pending),
        ]),
      ] : [
        S.statRow([
          S.stat('Safe yield', y.rangeText || (y.safeYieldM3PerH + ' m³/h'),
            'projected to ' + y.designPeriodDays + ' days, safety factor ' +
            y.safetyFactor),
          S.stat('Transmissivity', y.transmissivity + ' m²/day', 'preferred method'),
          S.stat('Pump intake', intakeM + ' m', 'below the top of the casing' +
            (intakeMoved ? ', ' + ({ analyst: 'set by the analyst and not at',
              seasonal: 'set for the drought-year low, deeper than' }[derived.design.pump_intake_by] ||
              'moved to plain casing from') + ' the ' + y.pumpDepthM +
              ' m the yield recommendation asked for' : '')),
          S.stat('Specific capacity', y.specificCapacity + ' m³/h per m'),
        ]),
        y.methods && y.methods.length ? S.table([
          { key: 'label', label: 'Method' },
          { key: 'transmissivity', label: 'T (m²/day)', align: 'right' },
        ], y.methods.concat([
          { label: 'Preferred', transmissivity: y.transmissivity },
        ])) : null,
        el('p.muted', y.basis + (y.envelopeBasis ? ' ' + y.envelopeBasis : '')),
      ]),

      card('Design basis', [
        design.basis.length
          ? el('ul', design.basis.map(function (b) { return el('li', b); }))
          : el('p.muted', 'No basis recorded.'),
      ]),

      card('Flags on this design', [
        flagList(design.flags, 'No flags raised on the design or the test.'),
      ]),

      signOffCard(view, {
        stage: 'design', what: 'the design', clean: clean,
        overrideLabel: 'Certified safe yield', overrideUnit: 'm³/h',
        overrideStart: y.safeYieldM3PerH || 0, overrideStep: 0.01,
        /* as the recommendation it replaces writes the unit */
        formatOverride: function (n) { return n + ' m3/h'; },
      }),
    ];
  }

  function spineQualityStage(view) {
    var q = view.quality;
    var judged = q.rows.filter(function (r) { return r.status !== 'no_guideline'; });
    /* Only rows the toolkit actually graded and found compliant. Counting
     * every non-"exceeds" status as within limits put the unevaluable and
     * the unmeasured in the compliant column. */
    var within = judged.filter(function (r) {
      return r.status === 'within_limits' || r.status === 'below_detection';
    });
    var ungraded = judged.filter(function (r) {
      return r.status === 'indeterminate' || r.status === 'not_measured';
    });
    var clean = q.verdictState === 'pass';
    var cor = q.corrosivity;
    var spine = charts.guidelineSpine(q.rows);

    return [
      card('The sample', [
        S.statRow([
          S.stat('Sampled', q.sampleDate || '—', q.laboratory || ''),
          S.stat('Within limits', within.length + ' / ' + judged.length,
            ungraded.length ? ungraded.length + ' could not be graded' : ''),
          S.stat('Health exceedances',
            q.healthExceedances.length ? String(q.healthExceedances.length) : 'none'),
          q.ionic ? S.stat('Ionic balance', q.ionic.errorPercent + ' %',
            'against a ±5 % acceptance limit') : null,
          cor ? S.stat('Corrosivity', cor.classification) : null,
        ].filter(Boolean)),
        spine ? charts.figure(spine,
          'Every determinand as a multiple of its own binding limit',
          { filename: 'guideline_spine' }) : null,
        el('p.muted', 'Limits come from the toolkit\'s standards table — the ' +
          'WHO health-based guideline value, the WHO acceptability value and ' +
          'the national standard, whichever binds.'),
      ]),

      q.ionic ? card('Ionic balance', [
        S.statRow([
          S.stat('Σ cations', q.ionic.cationsMeq + ' meq/L'),
          S.stat('Σ anions', q.ionic.anionsMeq + ' meq/L'),
          S.stat('Error', (q.ionic.errorPercent > 0 ? '+' : '') +
            q.ionic.errorPercent + ' %'),
        ]),
        el('p.muted', Math.abs(q.ionic.errorPercent) <= 5
          ? 'The analysis is internally consistent, so the rest of this page ' +
            'can be relied on.'
          : 'The analysis does not balance; treat every figure here with caution.'),
        q.ionic.usedAlkalinity
          ? el('p.muted', 'Bicarbonate was inferred from alkalinity.') : null,
      ]) : null,

      cor ? card('Corrosivity indices', [
        S.table([
          { key: '0', label: 'Index' }, { key: '1', label: 'Value' },
        ], [
          ['Langelier (LSI)', cor.lsi], ['Ryznar (RSI)', cor.rsi],
          ['Aggressive index', cor.aggressiveIndex],
          ['Larson-Skold', cor.larsonSkold],
          ['Classification', cor.classification],
        ]),
        /* Not "Handpump materials": the note underneath is about the rising
         * main and the wetted metal parts of whatever pump goes in, which on
         * a motorised installation is a pump nobody would call a handpump. */
        el('div.callout' + (cor.isAggressive ? '.callout-warn' : '.callout-ok'), [
          el('p', el('strong', 'Pump and rising main materials')),
          el('p', cor.materialsNote || cor.verdict),
        ]),
        cor.assumptions.length
          ? el('p.muted', cor.assumptions.join(' ')) : null,
      ]) : null,

      q.piper ? card('Hydrochemical facies', [
        /* A Piper diagram on its own tells a reader who cannot read one
         * nothing at all, which is what this card used to be. faciesOf names
         * the water type and says what it means, as the quality report now
         * does above the same figures. */
        faciesSentence(derived.sample),
        el('div.grid.grid-2', [
          charts.figure(charts.piper([derived.sample]), 'Piper diagram',
            { filename: 'piper' }),
          charts.figure(charts.stiff(derived.sample), 'Stiff diagram',
            { filename: 'stiff' }),
        ]),
      ].filter(Boolean)) : null,

      card('Exceedances', [
        S.table([
          { key: '0', label: 'Against' },
          { key: '1', label: 'Parameters' },
        ], [
          ['Health-based', q.healthExceedances.join(', ') || 'none'],
          ['National standard', q.nationalExceedances.join(', ') || 'none'],
          ['Acceptability', q.aestheticExceedances.join(', ') || 'none'],
        ]),
        el('p', q.verdict),
        q.wqi ? el('p.muted', 'Water quality index ' + q.wqi.value +
          ' — ' + q.wqi.rating + '.') : null,
        q.nationalExceedances.length ? provisionalStandardsNote() : null,
      ].filter(Boolean)),

      card('Flags on this analysis', [
        flagList(q.flags, 'No flags raised on the sample.'),
      ]),

      signOffCard(view, {
        stage: 'quality', what: 'the verdict', clean: clean,
        overrideLabel: 'Certified verdict',
        overrideStart: view.signOff.quality.recommended, overrideChoices: q.verdictChoices,
      }),
    ].filter(Boolean);
  }

  function spineCostingStage(view) {
    var c = view.costing;
    var stages = [];
    c.items.forEach(function (i) {
      if (stages.indexOf(i.stage) < 0) stages.push(i.stage);
    });

    /* the lines the design drives, so the analyst can see what moved with it */
    var designDriven = /casing|screen|gravel|grout|seal|drill/i;
    var boqRows = [];
    stages.forEach(function (stageName) {
      var lines = c.items.filter(function (i) { return i.stage === stageName; });
      var subtotal = lines.reduce(function (a, l) { return a + l.amount; }, 0);
      boqRows.push({ item: stageName, subtotal: true, amount: subtotal });
      lines.forEach(function (line) {
        boqRows.push({
          item: line.item, unit: line.unit, quantity: line.quantity,
          unitCost: line.unitCost, amount: line.amount,
          derived: designDriven.test(line.item), note: line.note,
        });
      });
    });

    return [
      card('What it costs', [
        S.statRow([
          S.stat('Direct cost', S.money(c.directCost, 0)),
          S.stat('Cost to build', S.money(c.totalCost, 0),
            'direct + ' + c.overheadsPercent + '% overheads'),
          S.stat('Price to client', S.money(c.price, 0),
            'cost + ' + c.marginPercent + '% margin'),
          S.stat('Per metre', S.money(c.costPerMetre, 0), 'cost basis'),
        ]),
        el('p.muted', 'RWSN Cost-Effective Boreholes: quantities come from the ' +
          'design on the section, and the contractor\'s cost is kept apart ' +
          'from the client\'s price.' +
          (c.contingencyPercent > 0 ? ' A ' + c.contingencyPercent +
            '% client-side contingency is shown separately on the Costing ' +
            'page, so the contract price stays honest.' : '')),
      ]),

      card('Bill of quantities', [
        S.table([
          { key: 'item', label: 'Item' },
          { key: 'unit', label: 'Unit' },
          { key: 'quantity', label: 'Quantity', align: 'right' },
          { key: 'unitCost', label: 'Unit cost (US$)', align: 'right',
            format: function (v) { return v === undefined ? '' : S.money(v, 2); } },
          { key: 'amount', label: 'Amount (US$)', align: 'right',
            format: function (v) { return S.money(v, 0); } },
        ], boqRows, {
          rowClass: function (row) { return row.subtotal ? 'row-warn' : ''; },
        }),
        el('p.muted', 'Quantities on the casing, screen, gravel pack, grout and ' +
          'drilling lines move with the screens on the section: both come from ' +
          'the same design object.'),
        c.assumptions.length ? el('div.section', [
          el('h4.section-title', 'Assumptions filled in where the design is silent'),
          el('ul', c.assumptions.map(function (a) { return el('li', a); })),
        ]) : null,
      ]),

      card('Where the money goes', [
        el('div.grid.grid-2', [
          S.section('By stage', S.table([
            { key: 'label', label: 'Stage' },
            { key: 'amount', label: 'US$', align: 'right',
              format: function (v) { return S.money(v, 0); } },
            { key: 'share', label: 'Share', align: 'right',
              format: function (v) { return v + '%'; } },
          ], c.byStage)),
          S.section('By resource category', S.table([
            { key: 'label', label: 'Category' },
            { key: 'amount', label: 'US$', align: 'right',
              format: function (v) { return S.money(v, 0); } },
            { key: 'share', label: 'Share', align: 'right',
              format: function (v) { return v + '%'; } },
          ], c.byCategory)),
        ]),
        S.section('Quantities from the design', S.table([
          { key: '0', label: 'Quantity' }, { key: '1', label: 'Value' },
        ], [
          ['Total depth', c.quantityBasis.totalDepthM + ' m'],
          ['Plain casing', c.quantityBasis.casingM + ' m'],
          ['Screen', c.quantityBasis.screenM + ' m'],
          ['Gravel pack interval', c.quantityBasis.gravelIntervalM + ' m'],
          ['Overburden', (c.quantityBasis.overburdenM === null
            ? '—' : c.quantityBasis.overburdenM + ' m')],
        ])),
      ]),

      card('Flags on this estimate', [
        flagList(c.flags, 'No flags raised on the estimate.'),
      ]),

      signOffCard(view, {
        stage: 'costing', what: 'the price',
        clean: c.flags.every(function (f) { return f.level === 'info'; }),
        overrideLabel: 'Price to client', overrideUnit: 'US$',
        overrideStart: Math.round(c.price), overrideStep: 50,
        formatOverride: function (n) { return S.money(n, 0); },
      }),
    ];
  }

  /* --- pumping test --------------------------------------------------------- */

  /* What a fitted method is worth, for the note beside its transmissivity:
   * the reason it was passed over, or that it was adopted only as the best
   * available, or - for the one adopted to standard - the caller's own words
   * (the recovery method's "preferred" used to be printed whether or not
   * the yield rested on it). */
  function methodStatus(analysis, method, adoptedText) {
    var why = C.whyNotAdopted(analysis, method);
    if (analysis.transmissivity_source === method) {
      return why ? ' — adopted as the best available; ' + why : adoptedText;
    }
    return why ? ' — not adopted: ' + why : '';
  }

  PAGES.pumping = function () {
    var nodes = [
      pageHead('Pumping test', 'Cooper-Jacob, Theis and recovery on the same ' +
        'readings, a step drawdown analysis where the test has steps, and a safe ' +
        'yield reported as a range over the assumptions it rests on.'),
      card('Test data', [
        uploadZone('pumping', 'Pumping test sheet (.xlsx or .docx)',
          'The standard workbook, or a Word field sheet: step or constant ' +
          'discharge, with the recovery block',
          '.xlsx,.xls,.docx'),
      ]),
    ];

    if (!derived.test) {
      nodes.push(S.empty('No pumping test loaded. Upload a sheet, or load the ' +
        'Dr Timbo or Kuntoloh sample from the Overview page.',
        button('Overview', function () { goto('overview'); }, { variant: 'ghost' })));
      /* the kit is printed before a test is run, so it is here before one is
       * loaded */
      nodes.push(fieldKitCard());
      return nodes;
    }

    var test = derived.test, analysis = derived.analysis;
    /* #/pumping/<borehole> names the borehole the test was run on; a project
     * holds one test, so the address says which borehole it has to be */
    itemNode(test.borehole_ref, nodes[1]);

    nodes.push(card('Discharge per step', [
      /* what was parsed, in the words a report uses for the test type */
      el('p', 'Parsed ' + C.testTypeText(test.test_type) + ' with ' +
        test.steps.length + ' pumping ' + S.plural(test.steps.length, 'series', 'series') +
        ' and ' + (test.recovery_time_min ? 'a' : 'no') + ' recovery record.'),
      el('p.muted', 'Discharge is often left off the field sheet. Enter the ' +
        'bucket-and-stopwatch figures here and every pending result is computed ' +
        'immediately — the value is kept in the project for this test, not in the ' +
        'file, so it survives a re-upload.'),
      S.table([
        { key: 'label', label: 'Step' },
        { key: 'n', label: 'Readings', align: 'right' },
        { key: 'tmax', label: 'Duration (min)', align: 'right' },
        { key: 'q', label: 'Discharge (m³/h)', align: 'right' },
      ], test.steps.map(function (step) {
        return {
          label: step.label, n: step.time_min.length,
          tmax: C.fmtNum(Math.max.apply(null, step.time_min)),
          q: S.numberInput(step.discharge_m3_per_h, function (value) {
            typeDischarge(test, step.step_number, value);
            recompute().then(refresh);
          }, { step: 'any', class: 'input cell cell-narrow',
            'aria-label': 'Discharge (m³/h), ' + step.label }),
        };
      })),
    ]));

    if (!analysis) {
      nodes.push(working('pumping')
        ? S.empty('Analysing the pumping test. The results appear here when the ' +
          'analysis finishes.')
        : S.empty('This test has not been analysed: ' +
          (derived.analysisNote || 'the analysis did not run.'),
          button('Analyse now', function () {
            var analysed = reanalyseTest();
            render();
            analysed.then(refresh);
          })));
      nodes.push(fieldKitCard());
      return nodes;
    }

    if (analysis.flags.length) {
      nodes.push(card('Data checks', [S.checkList(analysis.flags.map(function (f) {
        return { level: f.level, message: f.message, detail: f.context };
      }))]));
    }

    nodes.push(card('Field data', [
      charts.figure(charts.testOverview(test, analysis),
        'Water level through the pumping and recovery phases',
        { filename: 'test_overview' }),
    ]));

    var methodFigures = [];
    /* the flow regime first: it says which model the readings can be read
     * with (PLAN.md step 3.2) */
    var diag = charts.diagnostic(analysis);
    if (diag) methodFigures.push(charts.figure(diag, 'Diagnostic plot (Bourdet derivative)',
      { filename: 'diagnostic' }));
    var cj = charts.cooperJacob(analysis);
    if (cj) methodFigures.push(charts.figure(cj, 'Cooper-Jacob straight line fit',
      { filename: 'cooper_jacob' }));
    var rec = charts.recovery(analysis);
    if (rec) methodFigures.push(charts.figure(rec, 'Theis recovery analysis',
      { filename: 'recovery' }));
    var stepCurves = charts.stepDrawdown(test);
    if (stepCurves) methodFigures.push(charts.figure(stepCurves,
      'Step drawdown curves' + (C.hasDischarge(test) ? '' : ' (discharge pending)'),
      { filename: 'step_drawdown' }));
    var stepFig = charts.stepTest(analysis);
    if (stepFig) methodFigures.push(charts.figure(stepFig,
      'Step drawdown analysis', { filename: 'step_test' }));

    if (methodFigures.length) {
      nodes.push(card('Analysis', [
        el(methodFigures.length > 1 ? 'div.split' : 'div', methodFigures),
        /* a test whose discharge is pending has curves and no method yet */
        !analysis.recovery && !analysis.cooper_jacob && !analysis.theis &&
            !analysis.papadopulos_cooper ? null : S.table([
          { key: 'method', label: 'Method' },
          { key: 'T', label: 'Transmissivity (m²/day)', align: 'right' },
          { key: 'note', label: 'Note' },
        ], [
          analysis.recovery ? {
            method: 'Theis recovery',
            T: S.sig(analysis.recovery.transmissivity_m2_per_day, 4),
            /* "preferred" only when it was in fact adopted to standard */
            note: 'r² = ' + analysis.recovery.r_squared.toFixed(3) +
              methodStatus(analysis, 'recovery',
                ' — least affected by well losses, so preferred'),
          } : null,
          analysis.cooper_jacob ? {
            method: 'Cooper-Jacob',
            T: S.sig(analysis.cooper_jacob.transmissivity_m2_per_day, 4),
            note: analysis.cooper_jacob.u_check +
              methodStatus(analysis, 'cooper_jacob', ''),
          } : null,
          analysis.theis ? {
            method: 'Theis type curve',
            T: S.sig(analysis.theis.transmissivity_m2_per_day, 4),
            note: 'S = ' + S.sig(analysis.theis.storativity, 2) +
              (analysis.theis.storativity_reliable ? ''
                : ' — not resolvable from a single pumped well') +
              methodStatus(analysis, 'theis', ''),
          } : null,
          analysis.papadopulos_cooper ? {
            method: 'Papadopulos-Cooper',
            T: S.sig(analysis.papadopulos_cooper.transmissivity_m2_per_day, 4),
            /* no storativity: the paragraph below says why it is not given,
             * and the Streamlit page and both reports leave it out too */
            note: (analysis.papadopulos_cooper_invalid ||
                C.phraseTable('pumping.pc_status')[
                  analysis.transmissivity_source === 'papadopulos_cooper'
                    ? 'adopted' : 'reported']),
          } : null,
        ].filter(Boolean)),
        el('p.muted', C.diagnosticText(analysis.diagnostic)),
        analysis.diagnostic
          ? el('p.muted', C.diagnosticThresholdsText(config().pumping)) : null,
        analysis.papadopulos_cooper
          ? el('p.muted', C.papadopulosCooperText(analysis)) : null,
        Object.keys(analysis.disqualified || {}).length ? el('p.muted',
          'Not adopted for the yield: ' +
          Object.keys(analysis.disqualified).map(function (k) {
            return C.METHOD_LABELS[k] + ' (' + analysis.disqualified[k] + ')';
          }).join('; ') + '.') : null,
      ]));
    }

    var rec2 = analysis.yield_recommendation;
    var intake = recommendedIntake();
    nodes.push(card('Yield recommendation', [
      rec2.safe_yield_m3_per_h ? S.statRow([
        S.stat('Safe yield', C.yieldRangeText(rec2),
          'range over the assumptions it rests on'),
        S.stat('Long term yield',
          rec2.long_term_yield_m3_per_h.toFixed(2) + ' m³/h',
          'before the ' + rec2.safety_factor + '× safety factor'),
        S.stat('Specific capacity', rec2.specific_capacity_m3hr_per_m
          ? C.formatG(C.roundSig(rec2.specific_capacity_m3hr_per_m, 2), 2) +
            ' m³/h per m' : '—', rec2.specific_capacity_basis || ''),
        /* the depth the reports and the design print, not the day-of-test
         * depth alone */
        S.stat('Pump intake', intake[0] !== null ? intake[0].toFixed(0) + ' m' : '—',
          'below the top of the casing' + (intake[1] ? ', ' + intake[1] : '')),
      ]) : el('div.callout.callout-warn', el('p',
        'Yield recommendation pending: ' + rec2.pending_reason + '.')),
      /* what the yield is worth, beside the number, as every report prints it */
      rec2.safe_yield_m3_per_h
        ? (rec2.is_indicative
          ? el('div.callout.callout-warn', [
            el('p', el('strong', 'Indicative, not established')),
            el('p', rec2.confidence_text)])
          : el('p.muted', rec2.confidence_text))
        : null,
      el('p', rec2.basis),
      rec2.envelope_basis ? el('div.callout', el('p', rec2.envelope_basis)) : null,
      /* the bands from the data themselves, beside the assumptions' range */
      C.spreadParagraphs(analysis, config().pumping).length
        ? el('div.callout', C.spreadParagraphs(analysis, config().pumping)
          .map(function (line) { return el('p', line); })) : null,
      rec2.pump_depth_basis ? el('p.muted', rec2.pump_depth_basis) : null,
      pumpIntakeMovedNote(),
      rec2.safe_yield_m3_per_h ? el('p.muted',
        'At 20 litres per person per day over an eight hour pumping day, the ' +
        'safe yield serves about ' +
        S.thousands(Math.round(rec2.safe_yield_m3_per_h * 1000 * 8 / 20)) +
        ' people — use the lower end of the range where the supply must not ' +
        'fail in a dry year.') : null,
    ]));

    nodes.push(seasonalCard(derived.analysis));
    nodes.push(photoCard('pumping', 'Pumping test photographs'));
    nodes.push(reportCard('Pumping test report', 'pumping',
      'Test details, the full field data tables, each analysis method with its ' +
      'figure, the results summary and the yield recommendation.'));
    nodes.push(fieldKitCard());
    nodes.push(nextStep('Next, assess the water quality.', 'Water quality', 'quality'));
    return nodes;
  };

  /* The month the test was run and the size of the annual swing, and what
   * the yield becomes at the end of the dry season and in a drought year. A
   * test measures one day; the borehole has to supply the village on the
   * worst one, and those are months apart. */
  function seasonalSettings() {
    var stored = store.get('seasonal') || {};
    return {
      month: stored.month === undefined ? null : stored.month,
      rangeM: stored.rangeM === undefined ? null : stored.rangeM,
      touched: !!stored.touched,
    };
  }

  function currentSeasonal(analysis) {
    var chosen = seasonalSettings();
    var cfg = config();
    return C.seasonalYield(analysis, cfg.pumping, {
      month: chosen.touched ? chosen.month : undefined,
      annualRangeM: chosen.rangeM,
    });
  }

  function seasonalCard(analysis) {
    if (!analysis) return null;
    var chosen = seasonalSettings();
    var cfg = config();
    var read = C.monthOf(analysis.test && analysis.test.site
      ? analysis.test.site.date : '');
    var result = currentSeasonal(analysis);
    var months = [{ value: '0', label: 'not known' }].concat(
      C.MONTH_NAMES.map(function (name, i) {
        return { value: String(i + 1), label: name };
      }));
    var nodes = [
      el('p.muted', 'A pumping test measures one day. The borehole has to ' +
        'supply the village on the worst day, and those are months apart: the ' +
        'water table is highest at the end of the rains and lowest in April ' +
        'or May, so when the test was run changes what it proves.'),
      el('div.field-row', [
        field('Month the test was run',
          S.selectInput(String((chosen.touched ? chosen.month : read.month) || 0),
            months, function (v) {
              store.set('seasonal', Object.assign({}, store.get('seasonal') || {},
                { month: Number(v) || null, touched: true }));
              /* the intake the design draws, and the rising main priced to
               * it, follow the projection */
              rebuildDesign(); rebuildCosting();
              render();
            }), 'Read from the field sheet where it can be'),
        field('Annual water-table swing (m)',
          S.numberInput(chosen.rangeM === null
            ? cfg.pumping.seasonal_allowance_m : chosen.rangeM,
          function (v) {
            store.set('seasonal', Object.assign({}, store.get('seasonal') || {},
              { rangeM: (v === null || v === undefined) ? null : Number(v) }));
            rebuildDesign(); rebuildCosting();
            render();
          }, { min: 0, max: 30, step: 0.5 }),
        'Wet-season high to dry-season low. A single test cannot measure it'),
      ]),
    ];
    if (result.month_note) {
      nodes.push(el('div.callout.callout-warn', el('p', result.month_note)));
    }
    if (!result.is_established) {
      nodes.push(el('p.muted', result.pending_reason ||
        'The seasonal projection is not available for this test.'));
      return card('Through the year', nodes);
    }

    nodes.push(el('p', result.summary));
    nodes.push(S.table(
      ['Scenario', 'Further decline (m)', 'Static level (m)',
        'Available drawdown (m)', 'Safe yield (m3/h)', 'Pump intake (m)'],
      result.scenarios.map(function (sc) {
        return [sc.title, C.pyFixed(sc.decline_m, 1),
          C.fmtNum(sc.static_water_level_m), C.fmtNum(sc.available_drawdown_m),
          C.fmtNum(sc.safe_yield_m3_per_h),
          C.fmtNum(sc.pump_installation_depth_m)];
      })));
    if (result.dry_season_loss_percent > 1) {
      nodes.push(el('div.callout.callout-warn', el('p',
        'By the end of the dry season this borehole yields about ' +
        C.pyFixed(result.dry_season_loss_percent, 0) + '% less than it did on ' +
        'the day of the test. Size the supply on the dry-season figure.')));
    }
    /* the one intake depth, the deeper of the recommendation's and the
     * drought scenario's, with the reason */
    var intake = C.pumpIntakeDepth(analysis, result);
    if (intake[0] !== null) {
      nodes.push(el('div.callout', el('p', 'Set the pump intake at ' +
        C.fmtNum(intake[0]) + ' m below the top of the casing, ' +
        (intake[1] || 'deep enough for the drought case') +
        '. The pump is fitted once, and one that draws air in ' +
        'a bad year loses the village its borehole in the year it is needed ' +
        'most.')));
    }
    nodes.push(S.checkList(result.scenarios.map(function (sc) {
      return { level: 'info', message: sc.title + ' — ' + sc.note };
    })));
    nodes.push(el('p.muted', 'The annual range used is ' +
      C.pyFixed(result.annual_range_m, 1) + ' m — ' + result.range_source +
      '. It is the one number here a single test cannot measure, and every ' +
      'figure in the table moves with it.'));
    return card('Through the year', nodes);
  }

  /* --- procurement ----------------------------------------------------------
   * A bill of quantities is an estimate until somebody signs it. Afterwards
   * the money leaks in three places: work measured that nobody authorised,
   * work paid for twice, and retention nobody tracked. All three are shown
   * here rather than netted away.
   * ---------------------------------------------------------------------- */

  function procurementState() {
    return Object.assign({ contract: null, decision: null, site: null, measured: {}, variations: [],
      number: 1, date: '', previous: 0, due: '' }, store.get('procurement') || {});
  }

  function saveProcurement(patch) {
    store.set('procurement', Object.assign(procurementState(), patch));
    render();
  }

  PAGES.procurement = function () {
    var state = procurementState();
    var nodes = [
      pageHead('Procurement', 'A bill of quantities is an estimate until ' +
        'somebody signs it, and a contract afterwards. This page tracks what ' +
        'was measured against what was authorised, records the variation ' +
        'orders that move the line, and produces the interim payment ' +
        'certificate. Work that was done but nobody authorised is shown and ' +
        'withheld — not because it was unnecessary, but because paying for ' +
        'it is a decision somebody signs.'),
    ];

    if (!state.contract) {
      nodes.push(card('Award the contract', [
        el('p.muted', 'The cost estimate is not a contract until it is ' +
          'awarded. Freezing it here means the certificate is measured ' +
          'against the frozen copy, so a later change to the design cannot ' +
          'move what was signed.'),
        !derived.estimate
          ? S.empty('No cost estimate yet.',
            button('Costing & BoQ', function () { goto('costing'); },
              { variant: 'ghost' }))
          : el('div', [
            el('div.field-row', [
              field('Contract reference', S.textInput(
                store.get('procurement.ref', ''), function (v) {
                  store.set('procurement.ref', String(v).trim());
                }, { placeholder: 'WSD/2024/017' }), ''),
              field('Retention (%)', S.numberInput(
                store.get('procurement.retention', 10), function (v) {
                  store.set('procurement.retention', v === null ? 10 : Number(v));
                }, { min: 0, max: 25, step: 0.5 }), ''),
              field('Advance (%)', S.numberInput(
                store.get('procurement.advance', 0), function (v) {
                  store.set('procurement.advance', v === null ? 0 : Number(v));
                }, { min: 0, max: 50, step: 5 }), ''),
            ]),
            el('div.btn-row', [
              button('Award this estimate as the contract', function () {
                var site = store.get('site') || {};
                saveProcurement({
                  contract: C.contractFromEstimate(derived.estimate,
                    store.get('procurement.ref', '') || '(unreferenced)', {
                      contractor: site.contractor || '', client: site.client || '',
                      retention_percent: store.get('procurement.retention', 10),
                      advance_percent: store.get('procurement.advance', 0),
                    }),
                  /* the price signed for it, which the certificates print */
                  decision: spineLedger().costing || null,
                  /* and where its works are: the site details follow the log
                   * of the hole in hand, which may be the next one's by then */
                  site: Object.assign({}, site),
                  measured: {}, variations: [], number: 1, previous: 0,
                });
                S.toast('Contract frozen.', 'ok');
              }),
            ]),
          ]),
      ]));
      return nodes;
    }

    var contract = state.contract;
    var measurements = contract.lines.map(function (line) {
      return { code: line.code,
        quantity: Number(state.measured[line.code] || 0) };
    }).concat(Object.keys(state.measured).filter(function (code) {
      return !contract.lines.some(function (l) { return l.code === code; });
    }).map(function (code) {
      return { code: code, quantity: Number(state.measured[code] || 0) };
    }));
    var certificate = C.certify(contract, measurements, {
      number: state.number, date: state.date, variations: state.variations,
      previouslyCertifiedUsd: state.previous,
    });

    var due = String(state.due || '');
    nodes.push(card('Contract', [
      S.statRow([
        S.stat('Reference', contract.ref, (state.site || {}).community ? 'works at ' + state.site.community : ''),
        S.stat('Contract sum', C.money0(certificate.contract_sum_usd)),
        S.stat('Revised sum', C.money0(certificate.revised_sum_usd),
          'contract plus variations'),
        S.stat('Progress', certificate.percent_complete === null ? '—'
          : C.pyFixed(certificate.percent_complete, 0) + '%',
        'of the revised sum'),
      ]),
      /* the contract's completion date as any extension of time leaves it,
       * which the Portfolio page's contractor scorecards set the drilling
       * log's completion date against (PLAN.md step 6.3) */
      field(C.phrase('scorecards.page_due'), S.textInput(due, function (v) {
        saveProcurement({ due: String(v).trim() });
      }, { placeholder: '2024-06-30', 'data-procurement': 'due' }), C.phrase('scorecards.page_due_help')),
      due && C.isoDay(due) === null
        ? el('div.callout.callout-warn', el('p', C.phrase('scorecards.page_due_unread'))) : null,
      el('div.btn-row', [
        button('Start again from the estimate', function () {
          saveProcurement({ contract: null, decision: null, site: null, measured: {}, variations: [] });
        }, { variant: 'ghost' }),
      ]),
    ].filter(Boolean)));

    nodes.push(card('Measured to date', [
      el('p.muted', 'Cumulative quantities, not increments: this is ' +
        'everything done so far on each line. The certificate works out what ' +
        'is new.'),
      S.table([
        { key: 'code', label: 'Code', phone: { span: 3, bare: true } },
        { key: 'item', label: 'Item', phone: { span: 9, bare: true } },
        { key: 'unit', label: 'Unit', format: S.units },
        { key: 'contract_quantity', label: 'Contract', align: 'right' },
        { key: 'authorised_quantity', label: 'Authorised', align: 'right' },
        { key: 'measured_quantity', label: 'Measured to date', align: 'right',
          phone: { span: 8 },
          format: function (value, row) {
            return S.numberInput(state.measured[row.code] || 0, function (v) {
              var next = Object.assign({}, procurementState().measured);
              next[row.code] = v === null ? 0 : Number(v);
              saveProcurement({ measured: next });
            }, { min: 0, step: 1,
              'aria-label': 'Measured to date, ' + row.code + ' ' + row.item });
          } },
        { key: 'payable_amount_usd', label: 'Payable', align: 'right',
          format: function (v) { return C.money0(v); } },
      ], certificate.lines, { stack: true }),
    ]));

    nodes.push(variationCard(state, certificate));
    nodes.push(certificateCard(state, contract, certificate));
    return nodes;
  };

  function variationCard(state, certificate) {
    var draft = { ref: '', code: '', quantity_delta: 0, rate_usd: null,
      reason: '', authorised_by: '',
      date: new Date().toISOString().slice(0, 10) };
    var codes = state.contract.lines.map(function (line) {
      return { value: line.code, label: line.code + ' — ' + line.item };
    });
    var nodes = [
      el('p.muted', 'A variation is what makes extra work payable. It needs a ' +
        'reason and a name: an unsigned variation is a request, not an ' +
        'instruction.'),
    ];
    if (state.variations.length) {
      nodes.push(S.table(['Reference', 'Date', 'Code', 'Quantity', 'New rate',
        'Reason', 'Authorised by'],
      state.variations.map(function (v) {
        return [v.ref, v.date, v.code,
          (v.quantity_delta > 0 ? '+' : '') + C.formatG(v.quantity_delta),
          v.rate_usd === null || v.rate_usd === undefined ? '—'
            : C.money0(v.rate_usd),
          v.reason || '', v.authorised_by || ''];
      }), { stack: true, phone: [null, null, null, null, null, { span: 12 }, { span: 12 }] }));
    }
    nodes.push(el('div.field-row', [
      field('Reference', S.textInput('', function (v) {
        draft.ref = String(v).trim();
      }, { placeholder: 'VO-1' }), ''),
      field('Line', S.selectInput('', [{ value: '', label: 'choose a line' }]
        .concat(codes), function (v) { draft.code = v; }), ''),
      field('Quantity change', S.numberInput(0, function (v) {
        draft.quantity_delta = v === null ? 0 : Number(v);
      }, { step: 1 }), 'negative to omit work'),
      field('New rate (USD)', S.numberInput(null, function (v) {
        draft.rate_usd = (v === null || v === undefined) ? null : Number(v);
      }, { min: 0, step: 1 }), 'leave blank to keep the contract rate'),
    ]));
    nodes.push(el('div.field-row', [
      field('Reason', S.textInput('', function (v) { draft.reason = String(v); },
        { placeholder: 'Why the work changed' }), ''),
      field('Authorised by', S.textInput('', function (v) {
        draft.authorised_by = String(v).trim();
      }, { placeholder: 'Name' }), ''),
    ]));
    nodes.push(el('div.btn-row', [
      button('Record the variation', function () {
        if (!draft.ref || !draft.code) {
          S.toast('A variation needs a reference and a line.', 'warn');
          return;
        }
        saveProcurement({
          variations: procurementState().variations.concat([draft]),
        });
        S.toast('Recorded.', 'ok');
      }, { variant: 'ghost' }),
    ]));
    return card('Variation orders', nodes);
  }

  function certificateCard(state, contract, certificate) {
    var nodes = [
      el('div.field-row', [
        field('Certificate number', S.numberInput(state.number, function (v) {
          saveProcurement({ number: Math.max(Number(v) || 1, 1) });
        }, { min: 1, step: 1 }), ''),
        field('Date', S.textInput(state.date, function (v) {
          saveProcurement({ date: String(v).trim() });
        }, { placeholder: 'YYYY-MM-DD' }), ''),
        field('Previously certified (USD)',
          S.numberInput(state.previous, function (v) {
            saveProcurement({ previous: v === null ? 0 : Number(v) });
          }, { min: 0, step: 100 }),
        'leave this at zero on a later certificate and the work is paid for twice'),
      ]),
    ];
    if (certificate.problems.length) {
      nodes.push(S.checkList(certificate.problems.map(function (message) {
        return { level: 'warning', message: message };
      })));
    }
    nodes.push(el('div.callout.callout-' +
      (certificate.overmeasure_usd ? 'warn' : 'ok'),
    el('p', certificate.summary)));
    if (certificate.overmeasure_usd) {
      nodes.push(el('div.callout.callout-bad', el('p',
        C.money0(certificate.overmeasure_usd) + ' of work has been measured ' +
        'but not authorised, so it is not certified here. Record a variation ' +
        'order against those lines and it becomes payable on the next ' +
        'certificate.')));
    }
    nodes.push(S.table(['', ' '], C.contractSummaryRows(contract, certificate)));
    nodes.push(el('div.btn-row', [
      button('Interim payment certificate (.docx)', async function (event) {
        var host = event.target.closest('.card');
        var issued = null;
        charts.usePrintPalette(true);
        try {
          await S.withBusy(host, 'Building the certificate…', async function () {
            /* the price signed for this contract, not the one on today's
             * estimate, which goes on moving after the award. One signed since
             * is with its hole, whose log may be out of hand by now. */
            var holes = store.get('holes') || {};
            var signed = Object.keys(holes).map(function (hole) { return holes[hole].ledger; })
              .reduce(function (found, ledger) {
                return C.contractDecision(found, (ledger || {}).costing, contract);
              }, C.contractDecision(state.decision, spineLedger().costing, contract));
            var builder = await withSite(state.site || {}, async function () {
              return GWT.docx.paymentCertificate({
                style: config().style, contract: contract, certificate: certificate,
                signOff: C.signOffLines('procurement', { costing: signed }, { contract: contract }),
                /* a certificate makes no claim about the water, so it is not
                 * held back by the costing gate's design requirements */
                readiness: reportReadiness('procurement'),
                areaNote: areaNote(), areaMaps: await areaFigures(false),
                issue: issueFor('procurement'),
              });
            });
            var name = 'IPC_' + certificate.number + '.docx';
            var bytes = await builder.build();
            S.download(name, bytes);
            issued = recordIssue(builder.record, name, bytes);
          });
          S.toast('Certificate ready.' + codeWords(issued), 'ok');
        } catch (err) {
          S.toast('Could not build the certificate: ' + err.message, 'error');
        } finally {
          charts.usePrintPalette(false);
        }
      }),
    ]));
    return card('Certificate', nodes);
  }

  /* --- water quality -------------------------------------------------------- */

  /* The sentence that says what the Piper and Stiff diagrams show: the water
   * type, the milliequivalent percentages behind it and what that composition
   * means for where the water came from. Null without a complete major-ion
   * analysis, because there is then no facies to name. */
  function faciesSentence(sample) {
    var facies = sample ? C.faciesOf(sample) : null;
    return facies ? el('p', S.units(facies.sentence)) : null;
  }

  PAGES.quality = function () {
    var nodes = [
      pageHead('Water quality', 'Laboratory results against WHO and national ' +
        'limits, a charge balance check on the analysis itself, corrosivity and ' +
        'a materials recommendation, and the hydrochemical facies diagrams.'),
      card('Laboratory results', [
        uploadZone('quality', 'Water quality results (.xlsx)',
          'Parameter · value · unit, with "<0.01" for below-detection results'),
      ]),
    ];

    if (!derived.assessment) {
      nodes.push(S.empty('No water quality analysis loaded.',
        button('Overview', function () { goto('overview'); }, { variant: 'ghost' })));
      return nodes;
    }

    var a = derived.assessment;
    var toneFor = {
      /* A national exceedance is a compliance failure, not a taste problem,
       * so it reads as badly as a health one. A row that could not be graded
       * is its own thing: a question, not a finding. */
      exceeds_health: 'row-bad', exceeds_national: 'row-bad',
      exceeds_aesthetic: 'row-warn', indeterminate: 'row-info',
      within_limits: '',
    };

    nodes.push(card('Verdict', [
      el('div.callout.callout-' + C.VERDICT_TONE[a.verdict_state], [
        el('p', el('strong', C.verdictLong(a.verdict_state))),
        el('p', a.verdict),
      ]),
      S.statRow([
        a.wqi ? S.stat('Water quality index', String(a.wqi.value), a.wqi.rating) : null,
        a.health_risk ? S.stat('Hazard index', String(a.health_risk.hazard_index),
          a.health_risk.rating) : null,
        a.ionic ? S.stat('Ionic balance', a.ionic.error_percent.toFixed(1) + '%',
          Math.abs(a.ionic.error_percent) <= 5 ? 'within normal laboratory practice'
            : 'review the analysis') : null,
        a.corrosivity && a.corrosivity.rsi !== null
          ? S.stat('Corrosivity', a.corrosivity.classification,
            'Ryznar ' + a.corrosivity.rsi) : null,
      ].filter(Boolean)),
      a.flags.length ? S.checkList(a.flags.map(function (f) {
        return { level: f.level, message: f.message };
      })) : null,
    ]));

    nodes.push(card('Results against guideline values', [
      S.table([
        { key: 'parameter', label: 'Parameter', phone: { span: 6, bare: true },
          format: S.units },
        { key: 'value', label: 'Result', align: 'right', phone: { span: 3, order: 1 },
          format: function (v, row) {
            return v === null ? (row.below_detection ? '< DL' : '—') : C.fmtNum(v, 4);
          } },
        { key: 'unit', label: 'Unit', phone: { span: 3, order: 1 }, format: S.units },
        { key: 'who_health', label: 'WHO health', phone: { span: 3, order: 1 } },
        { key: 'sl_standard', label: 'National', phone: { span: 3, order: 1 } },
        { key: 'status', label: 'Status', phone: { span: 6, bare: true },
          format: function (v) {
            var tone = (v === 'exceeds_health' || v === 'exceeds_national') ? 'bad'
              : (v === 'within_limits' ? 'ok'
                : (v === 'exceeds_aesthetic' ? 'warn'
                  : (v === 'indeterminate' ? 'info' : null)));
            return S.badge(docx.statusLabel(v), tone);
          } },
        { key: 'remark', label: 'Remark', phone: { span: 12, bare: true, order: 2 } },
      ], a.rows, { stack: true,
        rowClass: function (row) { return toneFor[row.status] || ''; } }),
      provisionalStandardsNote(),
    ].filter(Boolean)));

    if (a.ionic) {
      nodes.push(card('Ionic balance', [
        el('p', 'Cations sum to ' + a.ionic.sum_cations_meq.toFixed(2) +
          ' meq/L and anions to ' + a.ionic.sum_anions_meq.toFixed(2) +
          ' meq/L, a charge balance error of ' + a.ionic.error_percent.toFixed(1) +
          '%. Errors within 5% are normal laboratory practice; 5 to 10% warrants ' +
          'review; more than 10% means an unreliable analysis or a missing ' +
          'major ion.' + (a.ionic.used_alkalinity_for_bicarbonate
            ? ' Bicarbonate was derived from the reported alkalinity.' : '')),
      ]));
    }

    if (a.corrosivity && a.corrosivity.rsi !== null) {
      nodes.push(card('Corrosivity and materials', [
        el('div.callout' + (a.corrosivity.is_aggressive ? '.callout-warn' : '.callout-ok'),
          el('p', a.corrosivity.verdict)),
        S.table([
          { key: 'index', label: 'Index' }, { key: 'value', label: 'Value', align: 'right' },
        ], [
          { index: 'Langelier Saturation Index (LSI)', value: a.corrosivity.lsi },
          { index: 'Ryznar Stability Index (RSI)', value: a.corrosivity.rsi },
          { index: 'Aggressive Index (AI)', value: a.corrosivity.aggressive_index },
          { index: 'Larson-Skold ratio', value: a.corrosivity.larson_skold },
        ]),
        el('p', a.corrosivity.materials_note),
        a.corrosivity.assumptions.length
          ? el('ul', a.corrosivity.assumptions.map(function (t) { return el('li.muted', t); }))
          : null,
      ]));
    }

    var piperNode = charts.piper([derived.sample]);
    var stiffNode = charts.stiff(derived.sample);
    if (piperNode || stiffNode) {
      nodes.push(card('Hydrochemical facies', [
        faciesSentence(derived.sample),
        el('div.split', [
          piperNode ? charts.figure(piperNode, 'Piper trilinear diagram',
            { filename: 'piper' }) : null,
          stiffNode ? charts.figure(stiffNode, 'Stiff diagram',
            { filename: 'stiff' }) : null,
        ]),
      ].filter(Boolean)));
    }

    nodes.push(photoCard('quality', 'Sampling photographs'));
    nodes.push(reportCard('Water quality report', 'quality',
      'Sample details, the full comparison table, the ionic balance, corrosivity ' +
      'and materials, the facies diagrams and the recommendations.'));
    nodes.push(nextStep('Next, cost the works.', 'Costing & BoQ', 'costing'));
    return nodes;
  };

  /* --- costing -------------------------------------------------------------- */

  PAGES.costing = function () {
    var costing = costingTyped();
    function bindCost(key, rebuild) {
      return function (value) {
        store.set('costing.' + key, value);
        rebuildCosting();
        render();
      };
    }
    var nodes = [
      pageHead('Costing & bill of quantities', 'The RWSN Borehole Costing Model: ' +
        'every line carries a construction stage and a resource category, and the ' +
        "contractor's cost is kept distinct from the client's price."),
      card('Inputs', [
        el('div.field-row', [
          field('Total depth (m)', S.numberInput(
            derived.design ? derived.design.total_depth_m : costing.total_depth_m,
            bindCost('total_depth_m'), { min: COST_DEPTH_M[0], max: COST_DEPTH_M[1],
              disabled: !!derived.design }),
            derived.design ? 'from the borehole design' : 'no design yet'),
          field('Overburden (m)',
            S.numberInput(costing.overburden_m, bindCost('overburden_m')),
            derived.design ? 'blank takes it from the drilling log, else from the sounding ranked first'
              : 'blank takes half the depth, at most 30 m'),
          field('Mobilisation, one way (km)',
            S.numberInput(costing.mobilisation_km, bindCost('mobilisation_km'))),
          field('Water quality samples',
            S.numberInput(costing.wq_samples, bindCost('wq_samples'))),
          field('Handpumps', S.numberInput(costing.handpumps, bindCost('handpumps')),
            'set 0 when the pump is a separate contract'),
        ]),
        el('div.field-row', [
          field('Overheads (%)', S.numberInput(costing.overheads, bindCost('overheads'))),
          field('Margin (%)', S.numberInput(costing.margin, bindCost('margin'))),
          field('Contingency (%)', S.numberInput(costing.contingency, bindCost('contingency'))),
          field('VAT / GST (%)', S.numberInput(costing.vat, bindCost('vat'))),
          field('Exchange rate (SLE per US$)',
            S.numberInput(costing.exchange, bindCost('exchange'))),
        ]),
      ]),
    ];

    if (!derived.estimate) {
      nodes.push(S.empty(derived.costNote || 'Enter a total depth (or produce a borehole design) to ' +
        'build the bill of quantities.'));
      return nodes;
    }

    var estimate = derived.estimate;
    nodes.push(card('Cost summary', [
      S.statRow([
        S.stat('Direct works', S.money(estimate.direct_cost_usd, 0)),
        S.stat('Total cost', S.money(estimate.total_cost_usd, 0),
          'including ' + estimate.overheads_percent + '% overheads'),
        S.stat('Cost per metre', S.money(estimate.cost_per_meter_usd, 0)),
        S.stat('Contract price', S.money(estimate.price_usd, 0),
          'with ' + estimate.margin_percent + '% margin'),
        S.stat('Planning budget', S.money(estimate.budget_usd, 0),
          'with ' + estimate.contingency_percent + '% contingency'),
      ]),
      el('div.split', [
        charts.figure(charts.costBreakdown(estimate, { mode: 'stage' }),
          'Direct cost by construction stage', { filename: 'cost_by_stage' }),
        charts.figure(charts.costBreakdown(estimate, { mode: 'category' }),
          'Direct cost by resource category', { filename: 'cost_by_category' }),
      ]),
      estimate.assumptions.length ? el('div', [
        el('h4', 'Assumptions where a figure was not supplied'),
        el('ul', estimate.assumptions.map(function (t) { return el('li.muted', t); })),
      ]) : null,
      estimate.flags.length ? S.checkList(estimate.flags.map(function (f) {
        return { level: f.level, message: f.message };
      })) : null,
    ]));

    var spreads = costSpreads();
    if (spreads) {
      nodes.push(card(C.phrase('cost_range.heading'), costSpreadNodes(
        C.costRangeText(spreads.single), C.costRangeRows(spreads.single),
        charts.costDistribution(spreads.single.curve, costMarks(spreads.single, false),
          { title: C.phraseTable('cost_range.marks').title }),
        C.phrase('cost_range.figure_caption'), 'cost_distribution')));
      /* what one more measurement is worth, beside the odds and the costs
       * it is worked out from (PLAN.md step 3.5) */
      nodes.push(card(C.phrase('measurement.heading'),
        measurementNodes(surveyMeasurements(spreads.single))));
    }

    /* where the drilling is split between the drag bit and the hammer: two
     * rates apart, and the reader could not see which metres had which */
    var split = derived.design && !(costing.overburden_m > 0) ? overburdenFromBasis() : null;
    nodes.push(card('Bill of quantities', [
      split ? el('p.muted', split.text) : null,
      S.table([
        { key: 'Code', label: 'Code', phone: { span: 3, bare: true } },
        { key: 'Stage', label: 'Stage', phone: { span: 9, bare: true } },
        { key: 'Item', label: 'Item', phone: { span: 12, bare: true } },
        { key: 'Unit', label: 'Unit', phone: { span: 3 }, format: S.units },
        { key: 'Quantity', label: 'Qty', align: 'right', phone: { span: 2 },
          format: function (v) { return S.thousands(v, 2); } },
        { key: 'Rate (USD)', label: 'Rate (US$)', align: 'right', phone: { span: 3 },
          format: function (v) { return S.thousands(v, 2); } },
        { key: 'Amount (USD)', label: 'Amount (US$)', align: 'right',
          format: function (v) { return S.thousands(v, 2); } },
      ], estimate.boq_rows(), { stack: true }),
      el('div.btn-row', [
        button('Download BoQ (.xlsx)', async function () {
          var rows = estimate.boq_rows();
          var header = Object.keys(rows[0]);
          var sheets = [
            { name: 'BoQ', rows: [header].concat(rows.map(function (r) {
              return header.map(function (h) { return r[h]; });
            })) },
            { name: 'Summary', rows: [['Item', 'US$', 'SLE']].concat([
              ['Direct works cost', estimate.direct_cost_usd, estimate.in_local(estimate.direct_cost_usd)],
              ['Overheads', estimate.overheads_usd, estimate.in_local(estimate.overheads_usd)],
              ['Total cost', estimate.total_cost_usd, estimate.in_local(estimate.total_cost_usd)],
              ['Margin', estimate.margin_usd, estimate.in_local(estimate.margin_usd)],
              ['Contract price', estimate.price_usd, estimate.in_local(estimate.price_usd)],
              ['Contingency', estimate.contingency_usd, estimate.in_local(estimate.contingency_usd)],
              ['Planning budget', estimate.budget_usd, estimate.in_local(estimate.budget_usd)],
            ]) },
          ];
          var bytes = await S.writeXlsx(sheets);
          S.download(S.slug(siteLabel()) + '_boq.xlsx', new Blob([bytes]));
        }, { variant: 'ghost' }),
      ]),
    ]));

    var workingRates = costingRates();
    nodes.push(card('Unit rates', [
      el('p.muted', 'The bundled rates are indicative and must be confirmed ' +
        'against current local prices before the estimate is used in a tender. ' +
        'Edit any rate here; blank restores the catalogue value. The minimum and ' +
        'maximum are what the cost distribution draws the rate between, and move ' +
        'in proportion with an edited rate.'),
      S.table([
        { key: 'code', label: 'Code', phone: { span: 3, bare: true } },
        { key: 'stage', label: 'Stage', phone: { span: 9, bare: true } },
        { key: 'item', label: 'Item', phone: { span: 12, bare: true } },
        { key: 'unit', label: 'Unit', phone: { span: 3 }, format: S.units },
        { key: 'rate', label: 'Rate (US$)', align: 'right', phone: { span: 3 } },
        { key: 'min', label: 'Min (US$)', align: 'right', phone: { span: 3 } },
        { key: 'max', label: 'Max (US$)', align: 'right', phone: { span: 3 } },
      ], C.loadRates().map(function (rate, i) {
        var working = C.rateTriangle(workingRates[i]);
        return {
          code: rate.code, stage: rate.stage, item: rate.item, unit: rate.unit,
          min: S.thousands(working[0], 2), max: S.thousands(working[2], 2),
          rate: S.numberInput(workingRates[i].unit_cost_usd,
            function (value) {
              store.set('costing.rateOverrides.' + rate.code, value);
              rebuildCosting(); render();
            }, { step: 'any', class: 'input cell cell-narrow',
              'aria-label': 'Rate (US$), ' + rate.code + ' ' + rate.item }),
        };
      }), { stack: true }),
    ]));

    /* The survey's odds at its first-ranked point are offered beside the
     * typed rate, never put in its place without a click: a programme
     * estimate that moved because a sounding was inverted on another page
     * would change silently. */
    var firstOdds = null;
    if ((derived.interpretations || []).length) {
      /* by position, not id: two points can share an id */
      var first = C.assessSiting(derived.interpretations, config().ves)[0].index;
      firstOdds = surveyOdds()[first] || null;
    }
    var offeredRate = firstOdds ? C.programmeRate(firstOdds) : null;
    nodes.push(card('Programme of works', [
      firstOdds ? el('div.callout', [
        el('p', C.programmeOffer(firstOdds)),
        button(C.phrase('odds.programme_use', { p: offeredRate }), function () {
          bindCost('success_rate')(offeredRate);
        }, { variant: 'ghost' }),
      ]) : null,
      el('div.field-row', [
        field('Successful boreholes required',
          S.numberInput(costing.programme_n, bindCost('programme_n'))),
        field('Siting success rate (%)',
          S.numberInput(costing.success_rate, bindCost('success_rate')),
          'the rest are budgeted as dry attempts'),
        field('Average move between sites (km)',
          S.numberInput(costing.inter_site_km, bindCost('inter_site_km'))),
      ]),
      derived.programme ? el('div', [
        S.statRow([
          S.stat('Attempts planned', String(derived.programme.n_attempted),
            'for ' + derived.programme.n_successful + ' successful boreholes'),
          S.stat('Programme cost', S.money(derived.programme.total_cost_usd, 0)),
          S.stat('Price per borehole',
            S.money(derived.programme.price_per_successful_well_usd, 0),
            'carrying the expected dry attempts'),
          S.stat('Planning budget', S.money(derived.programme.budget_usd, 0)),
        ]),
        charts.figure(charts.programmeGantt(derived.programme),
          'Indicative programme of works', { filename: 'programme' }),
        el('ul', derived.programme.assumptions.map(function (t) {
          return el('li.muted', t);
        })),
      ].concat(spreads && spreads.programme ? [el('h3', C.phrase('cost_range.heading'))]
        .concat(costSpreadNodes(
          [C.phrase('cost_range.which_is_which')].concat(
            C.programmeRangeText(spreads.programme)),
          C.programmeRangeRows(spreads.programme),
          charts.costDistribution(spreads.programme.curve, costMarks(spreads.programme, true),
            { title: C.phraseTable('cost_range.marks').programme_title }),
          C.phrase('cost_range.programme_figure_caption'), 'programme_distribution'))
        : [])) : el('p.muted', 'Set more than one borehole to see the package estimate.'),
    ]));

    nodes.push(reportCard('Cost estimate report', 'costing',
      'Method, the basis of the estimate, the full bill of quantities, the cost ' +
      'and price summary and the exclusions.'));
    nodes.push(nextStep('Next, the supervision checklists.', 'Supervision', 'supervision'));
    return nodes;
  };

  /* --- supervision ---------------------------------------------------------- */

  PAGES.supervision = function () {
    var items = C.loadChecklists();
    var responses = store.get('supervision.responses') || {};
    var evaluation = C.evaluateChecklist(items, responses);
    var checks = store.get('supervision.checks') || {};

    function bindCheck(key) {
      return function (value) {
        store.set('supervision.checks.' + key, value);
        render();
      };
    }

    var fieldChecks = [];
    if (S.isNum(checks.sand1) || S.isNum(checks.sand2) || S.isNum(checks.sand3)) {
      fieldChecks.push(C.sandContentCheck(
        [checks.sand1, checks.sand2, checks.sand3].filter(S.isNum)));
    }
    if (S.isNum(checks.deviation) && S.isNum(checks.plumbDepth) && S.isNum(checks.casingId)) {
      fieldChecks.push(C.verticalityCheck(checks.deviation, checks.plumbDepth, checks.casingId));
    }
    if (S.isNum(checks.designYield) && S.isNum(checks.openArea)) {
      fieldChecks.push(C.screenOpenAreaCheck(checks.designYield, checks.openArea));
    }
    if (derived.analysis && derived.analysis.yield_recommendation.specific_capacity_m3hr_per_m) {
      var last = derived.test.steps[derived.test.steps.length - 1];
      fieldChecks.push(C.specificCapacityCheck(last.discharge_m3_per_h || 0,
        derived.analysis.max_drawdown_m || 0));
    }
    if (S.isNum(checks.d50pack) && S.isNum(checks.d50aquifer)) {
      fieldChecks.push(C.packAquiferRatioCheck(checks.d50pack, checks.d50aquifer));
    }
    if (S.isNum(checks.casingOd) && derived.design) {
      fieldChecks.push(C.annularSpaceCheck(derived.design.borehole_diameter_in, checks.casingOd));
    }
    if (S.isNum(checks.loggedM) && S.isNum(checks.claimedM)) {
      fieldChecks.push(C.metresReconciliationCheck(checks.loggedM, checks.claimedM));
    }
    var ph = derived.sample ? C.sampleValue(derived.sample, 'ph') : null;
    if (ph !== null) fieldChecks.push(C.handpumpCorrosionCheck(ph));

    var dose = (S.isNum(checks.waterColumn) && S.isNum(checks.casingId))
      ? C.disinfectionDose(checks.waterColumn, checks.casingId) : null;

    var nodes = [
      pageHead('Supervision', 'The stage checklists from the RWSN and UNICEF ' +
        'supervision guidance, plus the numeric acceptance checks a supervisor ' +
        'applies on site.'),
      card('Progress', [
        el('div.callout' + (evaluation.critical_failures ? '.callout-bad'
          : (evaluation.critical_open ? '.callout-warn' : '.callout-ok')),
          el('p', evaluation.verdict)),
        S.statRow([
          S.stat('Answered', evaluation.answered + ' / ' + evaluation.total,
            evaluation.percent.toFixed(0) + '% complete'),
          S.stat('Critical failures', String(evaluation.critical_failures),
            'stop acceptance until resolved'),
          S.stat('Critical still open', String(evaluation.critical_open)),
        ]),
      ]),
    ];

    evaluation.stages.forEach(function (stage) {
      var stageItems = items.filter(function (i) { return i.checklist === stage.stage; });
      nodes.push(card(stage.title + ' — ' + stage.answered + '/' + stage.total, [
        /* on a phone at the rig the answer is what the page is for */
        S.table([
          { key: 'section', label: 'Section', phone: { span: 7, bare: true } },
          { key: 'text', label: 'Requirement', phone: { span: 12, bare: true, order: 1 } },
          { key: 'critical', label: 'Critical', phone: { span: 5, bare: true },
            format: function (v) { return v ? S.badge('critical', 'warn') : ''; } },
          { key: 'answer', label: 'Answer', phone: { span: 4, order: 2 } },
          { key: 'remark', label: 'Remark', phone: { span: 8, order: 3 } },
        ], stageItems.map(function (item) {
          var response = responses[item.item_id] || {};
          /* Read the other half of the response back out of the store rather
           * than out of this closure. The remark field does not re-render on
           * every keystroke, so the captured `response` is stale the moment
           * anything has been typed - and writing it back discarded whatever
           * the supervisor had just written. */
          function update(patch) {
            var current = store.get('supervision.responses.' + item.item_id) || {};
            store.set('supervision.responses.' + item.item_id, {
              item_id: item.item_id,
              status: patch.status !== undefined ? patch.status
                : (current.status || 'pending'),
              remark: patch.remark !== undefined ? patch.remark
                : (current.remark || ''),
            });
          }
          return {
            section: item.section, text: item.text, critical: item.critical,
            status: response.status || 'pending',
            answer: S.selectInput(response.status || 'pending',
              [{ value: 'pending', label: '—' }, { value: 'yes', label: 'Yes' },
               { value: 'no', label: 'No' }, { value: 'na', label: 'N/A' }],
              function (value) {
                update({ status: value });
                render();
              }, { class: 'input cell cell-narrow',
                'aria-label': 'Answer: ' + item.text }),
            remark: S.textInput(response.remark || '', function (value) {
              update({ remark: value });
            }, { class: 'input cell', 'aria-label': 'Remark: ' + item.text }),
          };
        }), {
          stack: true,
          /* a failed item is the reason the page exists, so it is marked */
          rowClass: function (row) {
            return row.status === 'no' ? 'row-bad' : '';
          },
        }),
      ]));
    });

    nodes.push(card('Field acceptance checks', [
      el('div.grid.grid-3', [
        el('div', [
          el('h4', 'Sand content'),
          field('Sample 1 (cm³)', S.numberInput(checks.sand1, bindCheck('sand1'))),
          field('Sample 2 (cm³)', S.numberInput(checks.sand2, bindCheck('sand2'))),
          field('Sample 3 (cm³)', S.numberInput(checks.sand3, bindCheck('sand3'))),
        ]),
        el('div', [
          el('h4', 'Verticality'),
          field('Deviation (mm)', S.numberInput(checks.deviation, bindCheck('deviation'))),
          field('Depth (m)', S.numberInput(checks.plumbDepth, bindCheck('plumbDepth'))),
          field('Casing inner diameter (mm)',
            S.numberInput(checks.casingId, bindCheck('casingId'))),
        ]),
        el('div', [
          el('h4', 'Screen and pack'),
          field('Design yield (L/s)', S.numberInput(checks.designYield, bindCheck('designYield'))),
          field('Screen open area (m²)', S.numberInput(checks.openArea, bindCheck('openArea'))),
          field('Casing outer diameter (mm)',
            S.numberInput(checks.casingOd, bindCheck('casingOd'))),
        ]),
        el('div', [
          el('h4', 'Filter pack'),
          field('Pack D50 (mm)', S.numberInput(checks.d50pack, bindCheck('d50pack'))),
          field('Aquifer D50 (mm)', S.numberInput(checks.d50aquifer, bindCheck('d50aquifer'))),
        ]),
        el('div', [
          el('h4', 'Drilled metres'),
          field('Logged (m)', S.numberInput(checks.loggedM, bindCheck('loggedM'))),
          field('Invoiced (m)', S.numberInput(checks.claimedM, bindCheck('claimedM'))),
        ]),
        el('div', [
          el('h4', 'Disinfection'),
          field('Water column (m)', S.numberInput(checks.waterColumn, bindCheck('waterColumn'))),
          dose ? el('p.muted', dose.summary) : el('p.muted',
            'Enter the water column and the casing inner diameter for the dose.'),
        ]),
      ]),
      fieldChecks.length ? S.table([
        { key: 'name', label: 'Check', phone: { span: 9, bare: true } },
        { key: 'measured', label: 'Measured', phone: { span: 6, order: 1 }, format: S.units },
        { key: 'limit', label: 'Acceptance limit', phone: { span: 6, order: 1 },
          format: S.units },
        { key: 'status', label: 'Result', phone: { span: 3, bare: true },
          format: function (v) {
            return S.badge(v, v === 'pass' ? 'ok' : (v === 'fail' ? 'bad' : null));
          } },
        { key: 'message', label: 'Note', phone: { span: 12, order: 2, bare: true },
          format: S.units },
      ], fieldChecks, {
        stack: true,
        rowClass: function (row) {
          return row.status === 'fail' ? 'row-bad' : (row.status === 'pass' ? 'row-ok' : '');
        },
      }) : el('p.muted', 'Enter measurements above to run the acceptance checks.'),
    ]));

    nodes.push(card('Minimum separation distances', [
      S.table([
        { key: 'structure', label: 'Structure' },
        { key: 'min_distance_m', label: 'Minimum distance (m)', align: 'right' },
        { key: 'note', label: 'Note' },
      ], C.loadSeparationDistances()),
    ]));

    nodes.push(card('Site notes and instructions', [
      el('p.muted', 'What was said on site: an instruction to the driller, a ' +
        'deviation agreed, a delay and its reason. Each line is printed in ' +
        'the supervision record under its own heading, which is the only ' +
        'place the written instruction survives the job.'),
      S.editableTable([
        { key: 'note', label: 'Note' },
      ], (store.get('supervision.notes') || []).map(function (note) {
        return { note: note };
      }), function (rows) {
        store.set('supervision.notes', rows
          .map(function (r) { return String(r.note || '').trim(); })
          .filter(Boolean));
      }, { addLabel: '+ Add a note' }),
    ]));

    var required = evidenceCard(items, responses);
    if (required) nodes.push(required);
    nodes.push(photoCard('supervision', 'Supervision photographs'));
    nodes.push(reportCard('Supervision record', 'supervision',
      'The summary, the full checklist record stage by stage, the field ' +
      'acceptance checks and the sign-off block.', { fieldChecks: fieldChecks }));
    nodes.push(nextStep('Finally, hand the borehole over.', 'Handover', 'handover'));
    return nodes;
  };

  /* --- handover ------------------------------------------------------------- */

  /* The community handover sheet (PLAN.md step 9.1). What it says is worked
   * out by C.communitySheetContent, which parity holds to the Python
   * engine's; this page gathers what that needs, shows what the sheet will
   * say before it is built, draws its picture and saves the document. */

  /* Whether the project rests on a bundled example: the handover report's
   * own readiness says so (the "field data" requirement), and a sheet built
   * from one says across its top that it is not about a real borehole, even
   * where that requirement was overridden to publish the example. */
  function onExampleData() {
    return (reportReadiness('handover').requirements || []).some(function (r) {
      return r.key === 'field_data' && (r.state === 'unmet' || r.state === 'overridden');
    });
  }

  /* The identifier the sheet names: the one typed on the card, else the one
   * the Asset registry holds for this project's borehole, as the Streamlit
   * app's box starts from it. */
  function sheetAssetId() {
    var typed = (store.get('handover') || {}).assetId;
    if (typed) return typed;
    var held = store.get('asset');
    return held && held.asset_id ? String(held.asset_id) : '';
  }

  /* The language the sheet is printed in (PLAN.md step 9.2): the one chosen
   * on the card while this build still offers it, else English. A project
   * saved where a translation was installed opens in English where it is
   * not, rather than not at all. */
  function sheetLanguage() {
    var chosen = (store.get('handover') || {}).language || '';
    return C.textLanguages().some(function (l) { return l.code === chosen; }) ? chosen : '';
  }

  function communitySheetNow(cfg) {
    var handover = store.get('handover') || {};
    return C.communitySheetContent(store.get('site'), {
      analysis: derived.analysis || null, quality: derived.assessment || null,
      committee: handover.committee || [], assetId: sheetAssetId(),
      hoursPerDay: typeof handover.hoursPerDay === 'number' ? handover.hoursPerDay : null,
      example: onExampleData(), config: cfg, language: sheetLanguage(),
    });
  }

  /* text broken at spaces into lines of at most width characters, as
   * reporting/community_sheet.py wrap_words breaks it */
  function wrapWords(text, width) {
    var lines = [];
    String(text).split(' ').forEach(function (word) {
      var last = lines.length - 1;
      if (lines.length && lines[last].length + 1 + word.length <= width) lines[last] += ' ' + word;
      else lines.push(word);
    });
    return lines;
  }

  /* The sheet's picture, drawn as reporting/community_sheet.py sheet_picture
   * draws it, to the same measurements in centimetres: on the left the
   * rings, each with its distance; beside them the key, what is to be kept
   * beyond each ring; and on the right, where the sheet carries a link to
   * the report page, the square to scan with its label. Returns {image,
   * widthCm} for GWT.docx.communitySheet. */
  function communitySheetPicture(content) {
    var keep = content.keep_away, report = content.report, rings = keep.rings;
    var PX = 80;   /* pixels to a centimetre: about 200 to the inch */
    var widthCm = report.payload ? 16.0 : 12.6, heightCm = 5.0;
    var ink = '#161a17', ground = '#f1f3f0', accent = '#1b7a2e';
    var canvas = document.createElement('canvas');
    canvas.width = Math.round(widthCm * PX);
    canvas.height = Math.round(heightCm * PX);
    var ctx = canvas.getContext('2d');
    /* centimetres from the left and from the foot, as the Python draws */
    function X(cm) { return cm * PX; }
    function Y(cm) { return (heightCm - cm) * PX; }
    function face(points, bold) {
      ctx.font = (bold ? 'bold ' : '') + (points / 72 * 2.54 * PX).toFixed(1) +
        'px system-ui, -apple-system, "Segoe UI", Arial, sans-serif';
    }
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    var cx = 2.5, cy = heightCm / 2, step = 2.2 / Math.max(rings.length, 1);
    ctx.lineWidth = 2.5;
    ctx.strokeStyle = ink;
    /* outermost first, so that each ring is drawn over the one beyond it */
    for (var k = rings.length; k >= 1; k -= 1) {
      ctx.beginPath();
      ctx.arc(X(cx), Y(cy), k * step * PX, 0, 2 * Math.PI);
      ctx.fillStyle = k % 2 ? ground : '#ffffff';
      ctx.fill();
      ctx.stroke();
    }
    /* Nothing in the picture is assumed to be as long as the English: every
     * word drawn is measured first, by the steps of
     * reporting/community_sheet.py (sheet_picture, key_layout,
     * label_layout). The English is drawn where it always was. */
    function wide(text, points, bold) {
      face(points, bold);
      return ctx.measureText(text).width / PX;
    }
    /** text broken at spaces into lines no wider than limit (fit_words) */
    function fitWords(text, limit, points) {
      var broken = [];
      String(text).split(' ').forEach(function (word) {
        var last = broken.length - 1;
        if (broken.length && wide(broken[last] + ' ' + word, points, false) <= limit) {
          broken[last] += ' ' + word;
        } else {
          broken.push(word);
        }
      });
      return broken;
    }
    /** How much smaller than its size the widest of some texts has to be
     * set to be no wider than limit (fit_scale): measured at the size it
     * will be drawn at, and again until it fits, because type is fitted to
     * the pixel grid and does not shrink in exact proportion. */
    function fitScale(texts, points, bold, limit, start) {
      var scale = start === undefined ? 1 : start;
      for (var turn = 0; turn < 8; turn += 1) {
        var widestNow = 0;
        for (var t = 0; t < texts.length; t += 1) {
          widestNow = Math.max(widestNow, wide(texts[t], points * scale, bold));
        }
        if (widestNow <= limit * (1 + 1e-9)) break;
        /* in proportion first, which is exact for type that shrinks evenly;
         * then a little under it each time, for type that does not */
        scale *= limit / widestNow * (turn === 0 ? 1 : 0.99);
      }
      return scale;
    }
    var distances = rings.map(function (ring) { return ring.label; });
    /* a distance wider than the picture has room for left of the rings'
     * centre is set smaller, all of them alike */
    var ringScale = fitScale(distances, 7, true, 2 * (cx - 0.1));
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    rings.forEach(function (ring, i) {
      /* the distance sits on its ring, at the foot, on a patch of white */
      face(7 * ringScale, true);
      var patch = ctx.measureText(ring.label).width + 0.12 * PX;
      var at = Y(cy - (i + 1) * step);
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(X(cx) - patch / 2, at - 0.15 * PX, patch, 0.3 * PX);
      ctx.fillStyle = ink;
      ctx.fillText(ring.label, X(cx), at);
    });
    ctx.beginPath();
    ctx.arc(X(cx), Y(cy), 0.13 * PX, 0, 2 * Math.PI);
    ctx.fillStyle = accent;
    ctx.fill();
    ctx.lineWidth = 1.5;
    ctx.stroke();
    /* the word at the centre: one wider than the innermost ring would be
     * struck through by it, so it is given a patch of white, and one wider
     * than the rings is set smaller */
    var centreScale = fitScale([keep.centre], 6.5, true, 2 * 2.2 - 0.2);
    var named = wide(keep.centre, 6.5 * centreScale, true);
    face(6.5 * centreScale, true);
    if (named > 2 * step) {
      var over = ctx.measureText(keep.centre).width + 0.12 * PX;
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(X(cx) - over / 2, Y(cy + 0.22 + 0.24), over, 0.3 * PX);
    }
    ctx.fillStyle = ink;
    ctx.textBaseline = 'alphabetic';
    ctx.fillText(keep.centre, X(cx), Y(cy + 0.22));

    /* The key: one entry a ring, nearest first, each thing on its own line.
     * The rows start after the widest distance, a distance with a long word
     * for its unit is set smaller rather than left to push the rows off the
     * picture, a row too long for the room beside the rings is broken at its
     * spaces, and a key too tall, or with a word no line can hold, is set
     * closer and smaller. A translated row must not run under the square a
     * phone scans or off the edge. */
    var clear = 0.25, gapAfter = 0.1, labelMax = 2.2, pitchCm = 0.42;
    var labelScale = fitScale(distances, 8, true, labelMax);
    var widest = distances.reduce(function (w, label) {
      return Math.max(w, wide(label, 8 * labelScale, true));
    }, 0);
    var textAt = Math.max(7.3, 6.0 + widest + gapAfter);
    var limit = (report.payload ? 12.8 : widthCm) - clear - textAt;
    var rows = rings.map(function (ring) {
      return ring.what.map(function (what) { return fitWords(what, limit, 7.5); });
    });
    var lines = Math.max(rings.length - 1, 0) * 0.5, every = [];
    rows.forEach(function (things) {
      things.forEach(function (broken) {
        lines += broken.length;
        broken.forEach(function (line) { every.push(line); });
      });
    });
    var scale = fitScale(every, 7.5, false, limit,
      Math.min(1, lines ? (heightCm - 0.4) / (lines * pitchCm) : 1));
    var pitch = pitchCm * scale;
    var y = heightCm / 2 + lines * pitch / 2 - 0.2 * scale;
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    rings.forEach(function (ring, i) {
      face(8 * labelScale * scale, true);
      ctx.fillText(ring.label, X(6.0), Y(y));
      face(7.5 * scale, false);
      rows[i].forEach(function (broken) {
        broken.forEach(function (line) {
          ctx.fillText(line, X(textAt), Y(y));
          y -= pitch;
        });
      });
      y -= pitch / 2;
    });

    if (report.payload) {
      var code = C.qrEncode(report.payload, { ecc: 'H' });
      var size = code.size, side = 2.9, left = 12.8, top = heightCm - 0.35;
      var cell = side / (size + 2);   /* a module of white all round */
      ctx.fillStyle = '#000000';
      for (var r = 0; r < size; r += 1) {
        for (var c = 0; c < size; c += 1) {
          if (code.modules[r][c]) {
            /* from this module's edge to the next one's, in whole pixels:
             * neighbours abut exactly, with no white line between two dark
             * ones and no dark run into a light one. A module a pixel or two
             * too wide was a square that phones could not read. */
            var x0 = Math.floor(X(left + (c + 1) * cell)), x1 = Math.floor(X(left + (c + 2) * cell));
            var y0 = Math.floor(Y(top - (r + 1) * cell)), y1 = Math.floor(Y(top - (r + 2) * cell));
            ctx.fillRect(x0, y0, x1 - x0, y1 - y0);
          }
        }
      }
      /* the label's lines keep to the room under the square: more of them
       * than the English has are set closer */
      /* broken as the English always was, at 24 characters; then a line
       * still wider than the room under the square is broken again by its
       * measure, and a word no line can hold sets the label smaller */
      var room = 3.3, label = [];
      wrapWords(report.caption, 24).forEach(function (line) {
        (wide(line, 6.5, false) > room ? fitWords(line, room, 6.5) : [line])
          .forEach(function (part) { label.push(part); });
      });
      var foot = top - side - 0.25;
      var between = Math.min(0.33, (foot - 0.15) / Math.max(label.length - 1, 1));
      face(6.5 * Math.min(1, between / 0.33 + 0.15) * fitScale(label, 6.5, false, room), false);
      ctx.fillStyle = ink;
      ctx.textAlign = 'center';
      label.forEach(function (line, n) {
        ctx.fillText(line, X(left + side / 2), Y(foot - n * between));
      });
    }
    return { image: { dataUrl: canvas.toDataURL('image/png'), mime: 'image/png',
      width: canvas.width, height: canvas.height }, widthCm: widthCm,
      /* how the key was laid out, as key_layout returns it, with the room a
       * row had: for whoever checks the picture, as the browser suite does */
      key: { textAt: textAt, labelScale: labelScale, scale: scale, limit: limit, rows: rows,
        /* the distance column: how wide the widest is as drawn */
        labelWidth: widest,
        /* each line of each row, as wide as it is drawn */
        widths: rows.map(function (things) {
          return things.map(function (broken) {
            return broken.map(function (line) { return wide(line, 7.5 * scale, false); });
          });
        }) } };
  }

  async function buildCommunitySheet(node) {
    var host = node ? node.closest('.card') : $('#page-host');
    var issued = null;
    try {
      await S.withBusy(host, 'Building the community sheet…', async function () {
        await need(REPORT_BUNDLES);
        var cfg = config();
        var content = communitySheetNow(cfg);
        var builder = GWT.docx.communitySheet({
          style: cfg.style, content: content, picture: communitySheetPicture(content),
          issue: issueFor('community_sheet'),
        });
        var bytes = await builder.build();
        /* a sheet in another language is a file of its own beside the
         * English one */
        var name = 'community_sheet_' + S.slug(siteLabel()) +
          (content.language.code ? '_' + content.language.code : '') + '.docx';
        S.download(name, bytes);
        issued = recordIssue(builder.record, name, bytes);
      });
      S.toast('Community sheet ready.' + codeWords(issued), 'ok');
    } catch (err) {
      S.toast('Could not build the community sheet: ' + err.message, 'error');
    }
  }

  function communitySheetCard() {
    var handover = store.get('handover') || {};
    /* what the sheet will say, as things stand */
    function said() {
      try {
        var content = communitySheetNow(config());
        return [
          el('h4', 'What the sheet will say'),
          content.example ? el('div.callout.callout-warn', el('p', content.example)) : null,
          el('ul', [el('li', content.water.headline), el('li', content.quality.headline)]),
          el('h4', 'What it could not say, and why'),
          el('ul.muted', content.notes.map(function (note) { return el('li', note); })),
        ];
      } catch (err) {
        /* a report address the registry will not print on a plate, or a
         * link too long for the square */
        return [el('div.callout.callout-bad', el('p', err.message))];
      }
    }
    /* Only this part is drawn again when a box changes. Drawing the whole
     * page again took the other box out from under the pointer that had
     * just left this one, and with it whatever was typed there next. */
    var saying = el('div', { 'aria-live': 'polite' }, said());
    function say() {
      S.clear(saying);
      S.append(saying, said());
    }
    /* The choice of language is offered only where a translation is: one
     * that names who translated it and who checked it, and has no fault
     * (C.textLanguages). With none, the sheet is English and says so. */
    var offered = C.textLanguages();
    return card('Community handover sheet', [
      el('p.muted', C.phrase('community_sheet.about')),
      el('div.field-row', [
        field('Hours the pump is used each day', S.numberInput(handover.hoursPerDay, function (v) {
          store.set('handover.hoursPerDay', v);
          say();
        }, { min: 0, max: 24, step: 0.5 }), 'for the amount of water in a day'),
        field('Borehole identifier', S.textInput(sheetAssetId(), function (v) {
          store.set('handover.assetId', String(v).trim());
          say();
        }), 'as on its plate, from the Asset registry'),
        offered.length ? field('Language of the sheet', S.selectInput(sheetLanguage(),
          [{ value: '', label: 'English' }].concat(offered.map(function (l) {
            /* two translations of one name are told apart by their codes */
            var twice = offered.filter(function (o) { return o.name === l.name; }).length > 1;
            return { value: l.code, label: twice ? l.name + ' (' + l.code + ')' : l.name };
          })), function (v) {
            store.set('handover.language', v);
            say();
          }), 'what the translation has no words for is printed in English') : null,
      ]),
      saying,
      el('div.btn-row', [
        button('Community sheet (.docx)', function (event) {
          buildCommunitySheet(event && event.currentTarget);
        }),
      ]),
    ]);
  }

  PAGES.handover = function () {
    var handover = store.get('handover');
    var nodes = [
      pageHead('Handover', 'The document the community and the district water ' +
        'office keep: what was built, what it yields, whether the water is safe ' +
        'and how to look after it.'),
      card('Handover details', [
        el('div.field-row', [
          field('Handover date', S.textInput(handover.date, function (v) {
            store.set('handover.date', v);
          })),
          /* The handover report's maintenance section follows this: a
           * submersible or solar pump has no rods to tighten and no strokes
           * to count, and the community used to be handed handpump care
           * whatever was installed. Left blank it asserts nothing, and the
           * data sheet omits the row rather than naming a pump nobody
           * recorded. */
          field('Pump installed', S.textInput(handover.pumpType, function (v) {
            store.set('handover.pumpType', v);
          }), 'e.g. India Mark II, submersible, solar'),
          /* handoverReport prints a tariff arrangement the browser had no way
           * to set, so the paragraph was unreachable here and present in every
           * Python handover. */
          field('Tariff arrangement', S.textInput(handover.tariffNote, function (v) {
            store.set('handover.tariffNote', v);
          }), 'how the committee collects and holds the user fees'),
        ]),
        el('h4', 'Water and sanitation committee'),
        S.editableTable([
          { key: 'name', label: 'Name' },
          { key: 'role', label: 'Role' },
          { key: 'contact', label: 'Contact' },
        ], handover.committee || [], function (rows) {
          store.set('handover.committee', rows);
        }, { addLabel: '+ Add member' }),
      ]),
    ];

    var ready = [
      ['Borehole design', !!derived.design, 'design'],
      ['Pumping test', !!derived.analysis, 'pumping'],
      ['Water quality', !!derived.assessment, 'quality'],
    ];
    nodes.push(card('What the handover report will carry', [
      S.table([
        { key: 'item', label: 'Input' },
        { key: 'state', label: 'State',
          format: function (v) { return S.badge(v ? 'ready' : 'missing', v ? 'ok' : 'warn'); } },
        /* a heading only a screen reader reads: the column is its buttons */
        { key: 'action', label: el('span.sr-only', 'Go to its page') },
      ], ready.map(function (r) {
        return {
          item: r[0], state: r[1],
          /* nothing to do is a blank, where the table's own dash reads as a value */
          action: r[1] ? el('span') : button('Go', function () { goto(r[2]); }, { variant: 'ghost' }),
        };
      })),
      el('p.muted', 'A missing input does not block the report; the section ' +
        'simply says what still has to be done.'),
    ]));

    nodes.push(photoCard('handover', 'Handover photographs'));
    nodes.push(photoCard('completion', 'Construction photographs'));
    nodes.push(reportCard('Project handover report', 'handover',
      'Project summary, works completed, the borehole data sheet, water quality, ' +
      'operation and maintenance guidance, the committee and the signature block.'));
    nodes.push(communitySheetCard());
    nodes.push(bundleCard());
    return nodes;
  };

  /* --- the evidence bundle (PLAN.md step 8.3) ------------------------------
   * One archive for the borehole (C.buildEvidenceBundle): the sheets the
   * project holds, as they were uploaded; the documents built in this
   * session, the latest of each, and any issued earlier that are added
   * here; the figures each document embeds; the issue records; and a
   * manifest.json of every file's SHA-256, with a README saying how to check
   * it. Made on this device's day, with the calibration set in force. The
   * Streamlit Handover page has the same section. */
  var bundleSession = { added: /** @type {Array<{name: string, bytes: Uint8Array}>} */ ([]) };

  function projectRecords() {
    return C.issueRecordsOf({ issued: store.get('issued') || [], asset: store.get('asset') });
  }

  /* the documents built in this session that a borehole's bundle carries:
   * those whose issue record the project holds (so a document built before
   * another project was opened stays out), not the calibration report or
   * the round sheets, which are about many boreholes
   * (shared.session_documents is the twin) */
  function bundleDocuments() {
    var held = Object.create(null);
    projectRecords().forEach(function (r) { held[r.sha256] = true; });
    return Object.keys(issuedThisSession).sort().map(function (name) { return issuedThisSession[name]; })
      .filter(function (doc) { return C.PROGRAMME_KINDS.indexOf(doc.kind) < 0 && held[doc.sha256] === true; });
  }

  function evidenceBundle() {
    var kinds = C.phraseTable('verification.evidence_kinds');
    var sources = store.get('sources') || {};
    /** @type {Array<*>} */
    var files = [];
    SOURCE_ROLES.forEach(function (role) {
      var source = sources[role];
      if (source && source.b64) {
        files.push({ folder: 'raw', name: source.name || role, data: S.base64ToBytes(source.b64), what: kinds[role] });
      }
    });
    /** @type {Array<{name: string, bytes: Uint8Array}>} */
    var documents = [];
    documents = documents.concat(bundleDocuments(), bundleSession.added);
    documents.forEach(function (doc) {
      files.push({ folder: 'reports', name: doc.name, data: doc.bytes });
      files = files.concat(C.documentFigures(doc.name, doc.bytes));
    });
    var site = store.get('site') || {};
    var stored = store.get('asset');
    var asset = stored ? C.assetFromDict(stored) : null;
    return C.buildEvidenceBundle(site.community || site.project || '', files, {
      borehole: asset ? asset.asset_id : '', madeOn: issueToday(),
      calibration: C.calibrationFacts(config().calibration || null), records: projectRecords() });
  }

  function bundleCard() {
    var held = bundleDocuments();
    var rows = held.map(function (doc) { return [doc.name, 'built in this session']; })
      .concat(bundleSession.added.map(function (doc) { return [doc.name, 'added here']; }));
    return card('Evidence bundle', [
      el('p.muted', C.phrase('bundle.page_lead')),
      el('p.muted', held.length ? C.phrase('bundle.page_documents') : C.phrase('bundle.page_no_documents')),
      rows.length ? S.table(['Document', 'From'], rows) : null,
      el('div.btn-row', [
        button('Add documents issued earlier (.docx)', async function () {
          var list = await S.pickFile('.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document',
            true);
          if (!list || !list.length) return;
          for (var i = 0; i < list.length; i++) {
            try {
              bundleSession.added.push({ name: list[i].name,
                bytes: new Uint8Array(/** @type {ArrayBuffer} */ (await S.readFile(list[i]))) });
            } catch (e) {
              S.toast('Could not read ' + list[i].name + ': ' + e.message, 'error');
            }
          }
          render();
        }, { variant: 'ghost' }),
        bundleSession.added.length ? button('Clear the added documents', function () {
          bundleSession.added = [];
          render();
        }, { variant: 'ghost' }) : null,
        button('Download evidence bundle', function () {
          var built;
          try {
            built = evidenceBundle();
          } catch (e) {
            S.toast(String(e && e.message || e), 'error');
            return;
          }
          var name = 'Evidence_Bundle_' + S.slug(siteLabel()) + '.zip';
          S.download(name, new Blob([built.bytes], { type: 'application/zip' }));
          S.toast('Saved ' + name + '. ' + C.phrase('bundle.built', { files: built.facts.files.length,
            documents: built.facts.documents.length, sha256: built.sha256 }), 'ok');
        }),
      ]),
    ]);
  }

  /* --- pumping test co-pilot ------------------------------------------------ */

  /* A module of its own, gwt-pump-copilot.js, which render() fetches with the
   * charts before the page is first drawn (MODULE_PAGES). */
  PAGES.pumpcopilot = function () { return GWT.pumpCopilot.page(); };

  /* --- templates ------------------------------------------------------------ */

  var TEMPLATE_SPECS = {
    ves: {
      label: 'VES field data', file: 'ves_template.xlsx',
      sheets: function () {
        return [{ name: 'VES 1', rows: [
          ['SCHLUMBERGER ARRAY VES FIELD DATA'],
          ['Client', '', 'Community', ''],
          ['Project', '', 'Sounding Number', 'VES 1'],
          ['District', '', 'Chiefdom', ''],
          ['GPS Coordinate East', '', 'GPS Coordinate North', ''],
          ['Elevation', '', 'Date', ''],
          ['Field Supervisor', '', 'Instrument', ''],
          [],
          ['No.', 'AB/2 (m)', 'MN (m)', 'Apparent Resistivity (ohm-m)'],
          [1, 1.5, 0.5, ''], [2, 2, 0.5, ''], [3, 3, 0.5, ''], [4, 4, 0.5, ''],
          [5, 6, 0.5, ''], [6, 8, 0.5, ''], [7, 10, 0.5, ''], [8, 15, 0.5, ''],
          [9, 15, 5, ''], [10, 20, 5, ''], [11, 25, 5, ''], [12, 30, 5, ''],
          [13, 40, 5, ''], [14, 50, 5, ''], [15, 60, 5, ''], [16, 80, 5, ''],
          [17, 100, 5, ''],
        ] }];
      },
      note: 'One worksheet per sounding. Repeat an AB/2 with the new MN at a ' +
        'segment change — both readings are kept.',
    },
    drilling: {
      label: 'Drilling log', file: 'drilling_log_template.xlsx',
      sheets: function () {
        return [{ name: 'Drilling Log', rows: [
          ['BOREHOLE DRILLING LOG'],
          ['Community', '', 'Client', ''],
          ['Contractor', '', 'Borehole Ref. No.', ''],
          ['District', '', 'Chiefdom', ''],
          ['Drilling Method', '', 'Drill Rig', ''],
          ['Start Date', '', 'Completion Date', ''],
          ['Total Depth', '', 'BH Status', ''],
          ['Grouting Depth', '', 'Screens installed (m)', ''],
          [],
          ['Depth Interval (m)', 'From', 'To', 'Penetration rate (m/min)',
            'Sample description / lithology', 'Bit diameter (in)', 'Water strike (m)'],
          ['0-3', '', '', '', '', '', ''],
          ['3-6', '', '', '', '', '', ''],
          ['6-9', '', '', '', '', '', ''],
        ] }];
      },
      note: 'Format the depth column as Text before typing "5-10", or Excel ' +
        'converts it to a date and the row is skipped. Fill "Screens installed" ' +
        'as ranges ("25-35; 48-53") once the string is set: the drawing is then ' +
        'an as-built record rather than a design.',
    },
    daily: {
      label: "Driller's daily report", file: 'daily_log_template.xlsx',
      sheets: function () {
        var rows = [
          ["DRILLER'S DAILY REPORT"],
          ['Community', '', '', 'Borehole Ref. No.', ''],
          ['Date', '', '', 'Drill rig', ''],
          ['Contractor', '', '', 'Supervisor', ''],
          ['Weather / site conditions', '', '', 'Record taker', ''],
          [],
          ['Time from', 'Time to', 'Depth from (m)', 'Depth to (m)',
            'Formation / activity', 'Water strike (m)', 'Airlift yield (L/s)'],
        ];
        for (var i = 0; i < 14; i++) rows.push(['', '', '', '', '', '', '']);
        rows.push([]);
        rows.push(['Metres drilled today', '', 'Cumulative metres', '',
          'Casing installed today (m)', '']);
        rows.push(['Standing / breakdown hours', '', 'Reason', '']);
        rows.push([]);
        rows.push(['Rig operator signature', '', '', 'Supervisor signature', '']);
        rows.push([]);
        rows.push(['Notes: one row per drilled interval or activity (moving, ' +
          'standing, casing). Both signatures are required every day; the ' +
          'office checks invoiced metres against these logs.']);
        return [{ name: 'Daily Log', rows: rows }];
      },
      note: 'The daily record the supervision guidance expects, and what ' +
        'invoiced metres are checked against. One row per drilled interval ' +
        'or activity, and both signatures every day.',
    },
    pumping: {
      label: 'Pumping test', file: 'pumping_test_template.xlsx',
      sheets: function () {
        /** @type {Array<Array<*>>} */
        var rows = [
          ['PUMPING TEST FIELD SHEET (STEP / CONSTANT DISCHARGE)'],
          ['Community', '', '', 'Date', '', '', 'GPS Coordinate East', ''],
          ['Client', '', '', 'Length of each step (min)', '', '', 'GPS Coordinate North', ''],
          ['Borehole Ref. No.', '', '', 'Test Type', 'step', '', 'Depth of Borehole', ''],
          ['Static Water Level', '', '', 'Pump Setting', '', '', 'Test conducted by', ''],
          ['Step 1 Q (m3/h)', '', 'Step 2 Q (m3/h)', '', 'Step 3 Q (m3/h)', '',
            'Step 4 Q (m3/h)', ''],
          [],
          ['Time (min)', 'Water Level (m)', 'Drawdown (m)',
            'Time (min)', 'Water Level (m)', 'Drawdown (m)',
            'Time (min)', 'Water Level (m)', 'Recovery (m)'],
        ];
        /* the co-pilots' and the field kit's schedule (data/field.yaml), to
         * the end of the hour each group covers */
        C.readingMinutes(60).forEach(function (t) {
          rows.push([t, '', '', t, '', '', t, '', '']);
        });
        return [{ name: 'Pumping Test', rows: rows }];
      },
      note: 'The Drawdown and Recovery columns are the increment between ' +
        'readings; the toolkit never uses them — true drawdown is recomputed ' +
        'from water level minus static level.',
    },
    quality: {
      label: 'Water quality results', file: 'water_quality_template.xlsx',
      sheets: function () {
        var params = [
          ['pH', 'pH units'], ['Temperature', 'deg C'],
          ['Electrical conductivity', 'uS/cm'], ['TDS', 'mg/L'],
          ['Turbidity', 'NTU'], ['Total hardness', 'mg/L'], ['Alkalinity', 'mg/L'],
          ['Calcium', 'mg/L'], ['Magnesium', 'mg/L'], ['Sodium', 'mg/L'],
          ['Potassium', 'mg/L'], ['Chloride', 'mg/L'], ['Sulfate', 'mg/L'],
          ['Bicarbonate', 'mg/L'], ['Nitrate', 'mg/L'], ['Nitrite', 'mg/L'],
          ['Ammonia', 'mg/L'], ['Iron', 'mg/L'], ['Manganese', 'mg/L'],
          ['Fluoride', 'mg/L'], ['Arsenic', 'mg/L'], ['Lead', 'mg/L'],
          ['E. coli', 'CFU/100mL'], ['Total coliforms', 'CFU/100mL'],
        ];
        return [{ name: 'Water Quality', rows: [
          ['WATER QUALITY LABORATORY RESULTS'],
          ['Community', '', 'Client', ''],
          ['Sample ID', '', 'Borehole Ref. No.', ''],
          ['Sample Date', '', 'Laboratory', ''],
          [],
          ['Parameter', 'Value', 'Unit', 'Detection limit', 'Method'],
        ].concat(params.map(function (p) { return [p[0], '', p[1], '', '']; })) }];
      },
      note: 'Write "<0.01" for a below-detection result; the value is then ' +
        'treated as unknown rather than as a concentration equal to the limit.',
    },
  };

  /* PLAN.md step 2.2: the sounding checked at the peg, in gwt-ves-copilot.js */
  PAGES.vescopilot = function () {
    return GWT.vesCopilot.page();
  };

  /* PLAN.md step 2.3: the drilling log kept at the rig, in gwt-drill-copilot.js */
  PAGES.drillcopilot = function () {
    return GWT.drillCopilot.page();
  };

  /* --- the field kit (PLAN.md step 2.5) --------------------------------------
   * Printed sheets for a crew with no device: one pumping test sheet for each
   * borehole named, and the three quick cards. The content is the engine's
   * (C.fieldKitContent, held to groundwater/field_kit.py by parity); the
   * Streamlit app builds the same kit on its Templates and Pumping test
   * pages. The boreholes typed in are kept for the session, not the project.
   * ---------------------------------------------------------------------- */

  var fieldKitDraft = null;

  function knownBoreholes() {
    var refs = [derived.log && derived.log.borehole_ref,
      derived.test && derived.test.borehole_ref].filter(Boolean);
    return refs.filter(function (ref, i) { return refs.indexOf(ref) === i; });
  }

  function fieldKitCard() {
    var box = /** @type {HTMLTextAreaElement} */ (el('textarea.input', {
      rows: 3, 'data-fieldkit': 'boreholes',
      placeholder: 'One borehole identifier a line, as the sheet should print it',
    }));
    box.value = fieldKitDraft === null ? knownBoreholes().join('\n') : fieldKitDraft;
    box.addEventListener('input', function () { fieldKitDraft = box.value; });
    var build = button('Field kit (.docx)', function (event) {
      buildFieldKit(box.value.split(/\r?\n/), event.target);
    });
    build.setAttribute('data-fieldkit', 'build');
    return card('Field kit', [
      el('p.muted', C.phrase('field_kit.about')),
      field('Boreholes', box),
      el('div.btn-row', [build]),
    ]);
  }

  async function buildFieldKit(boreholes, node) {
    var host = node ? node.closest('.card') : $('#page-host');
    var issued = null;
    try {
      await S.withBusy(host, 'Building the field kit…', async function () {
        await need(REPORT_BUNDLES);
        var cfg = config();
        var content = C.fieldKitContent(store.get('site'), boreholes, cfg);
        if (!content.sheets.length) {
          throw new Error('name at least one borehole, one a line.');
        }
        var builder = GWT.docx.fieldKit({
          style: cfg.style, content: content,
          symbols: content.sheets.map(function (sheet) {
            return qrDataUrl(sheet.payload, { ecc: 'H', scale: 8 });
          }),
          issue: issueFor('field_kit'),
        });
        var bytes = await builder.build();
        var name = 'field_kit_' + S.slug(content.project || siteLabel()) + '.docx';
        S.download(name, bytes);
        issued = recordIssue(builder.record, name, bytes);
      });
      S.toast('Field kit ready.' + codeWords(issued), 'ok');
    } catch (err) {
      S.toast('Could not build the field kit: ' + err.message, 'error');
    }
  }

  PAGES.templates = function () {
    return [
      pageHead('Templates', 'Blank workbooks in exactly the layout the readers ' +
        'expect. Fill one in the field, upload it, and every analysis follows.'),
      el('div.grid.grid-2', Object.keys(TEMPLATE_SPECS).map(function (key) {
        var spec = TEMPLATE_SPECS[key];
        return card(spec.label, [
          el('p.muted', spec.note),
          button('Download ' + spec.file, async function () {
            var bytes = await S.writeXlsx(spec.sheets());
            S.download(spec.file, new Blob([bytes]));
          }),
        ]);
      })),
      card('All of them at once', [
        button('Download every template (' +
          Object.keys(TEMPLATE_SPECS).length + ')', async function () {
          for (var key in TEMPLATE_SPECS) {
            if (!Object.prototype.hasOwnProperty.call(TEMPLATE_SPECS, key)) continue;
            var spec = TEMPLATE_SPECS[key];
            var bytes = await S.writeXlsx(spec.sheets());
            S.download(spec.file, new Blob([bytes]));
            await new Promise(function (r) { setTimeout(r, 250); });
          }
        }),
      ]),
      fieldKitCard(),
    ];
  };

  /* --- scanned sheets ------------------------------------------------------- */

  var SCAN_MIME = {
    pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg',
    jpeg: 'image/jpeg', webp: 'image/webp', gif: 'image/gif',
  };

  async function buildReviewWorkbook(document) {
    var bytes = await S.writeXlsx(C.reviewWorkbookSheets(document));
    var stem = String(document.source).replace(/\.[^.]+$/, '') || 'scan';
    S.download(stem + '_review.xlsx', new Blob([bytes]));
  }

  async function buildFilledVesTemplate(document) {
    var blank = TEMPLATE_SPECS.ves.sheets()[0];
    var rows = C.fillVesTemplateSheets(document, blank.rows);
    var bytes = await S.writeXlsx([{ name: 'VES 1', rows: rows }]);
    var stem = String(document.source).replace(/\.[^.]+$/, '') || 'scan';
    S.download(stem + '_ves_template.xlsx', new Blob([bytes]));
  }

  PAGES.extract = function () {
    var doc = derived.extraction;
    var apiKey = getApiKey();
    var nodes = [
      pageHead('Scanned sheets', 'A sheet that arrived as a PDF or a photograph, ' +
        'turned into the same records an uploaded template produces. A PDF with ' +
        'a text layer is read here in the page; a photograph has no text to ' +
        'read and goes to Claude. Uncertain values are highlighted in the ' +
        'review workbook, never silently accepted.'),
      card('Read a sheet', [
        el('p.muted', 'PDF, PNG, JPEG or WebP. Nothing is uploaded for the ' +
          'text-layer path — the whole PDF reader runs in this page.'),
        el('div.btn-row', [
          button('Read a text PDF', async function (event) {
            var file = await S.pickFile('.pdf,application/pdf');
            if (!file) return;
            var host = event.target.closest('.card');
            try {
              await S.withBusy(host, 'Reading the PDF…', async function () {
                var bytes = new Uint8Array(await S.readFile(file, 'arrayBuffer'));
                derived.extraction = await C.extractPdfText(bytes, file.name);
              });
              S.toast('Read a ' + derived.extraction.document_kind + ' sheet.', 'ok');
            } catch (e) {
              S.toast(e.message, 'error');
            }
            render();
          }),
          button('AI assisted extraction', async function (event) {
            if (!apiKey) {
              S.toast('Set an Anthropic API key on the Settings page first.', 'warn');
              goto('settings');
              return;
            }
            var file = await S.pickFile('.pdf,.png,.jpg,.jpeg,.webp');
            if (!file) return;
            var host = event.target.closest('.card');
            try {
              await S.withBusy(host, 'Transcribing the sheet with Claude…',
                async function () {
                  var bytes = new Uint8Array(await S.readFile(file, 'arrayBuffer'));
                  var extension = (file.name.split('.').pop() || '').toLowerCase();
                  derived.extraction = await C.extractWithClaude({
                    apiKey: apiKey,
                    model: store.get('extraction.model') || undefined,
                    base64: S.bytesToBase64(bytes),
                    mediaType: file.type || SCAN_MIME[extension] || 'application/pdf',
                    source: file.name,
                  });
                });
              S.toast('Transcribed a ' + derived.extraction.document_kind + ' sheet.', 'ok');
            } catch (e) {
              S.toast(e.message, 'error');
            }
            render();
          }, { variant: 'ghost' }),
          doc ? button('Clear', function () {
            derived.extraction = null; render();
          }, { variant: 'ghost' }) : null,
        ]),
        !apiKey ? el('p.muted', 'The AI path needs an Anthropic API key, set on ' +
          'the Settings page. It is the only feature here that sends anything ' +
          'anywhere, and it sends the sheet to Anthropic.') : null,
      ]),
    ];

    if (!doc) {
      nodes.push(S.empty('Nothing read yet. A field sheet printed from the ' +
        'templates carries a text layer and reads straight through; a photo of ' +
        'a handwritten sheet needs the AI path.'));
      return nodes;
    }

    var items = C.reviewItems(doc);
    nodes.push(card('What was read', [
      S.statRow([
        S.stat('Sheet type', doc.document_kind.replace(/_/g, ' ')),
        S.stat('Header fields', String(doc.header.length)),
        S.stat('Tables', String(doc.tables.length)),
        S.stat('To review', String(items.length),
          items.length ? 'checked by hand before use' : 'nothing flagged'),
      ]),
      el('p.muted', doc.notes + ' Extractor: ' + doc.extractor + '.'),
      el('div.btn-row', [
        button('Download review workbook (.xlsx)', async function () {
          try {
            await buildReviewWorkbook(doc);
          } catch (e) {
            S.toast('Could not write the review workbook: ' + e.message, 'error');
          }
        }),
        /* a table whose readings the template cannot take is not offered as
         * one: "Needs a human" says why */
        doc.document_kind === 'ves' && doc.tables.length &&
          !C.vesTemplateColumns(doc.tables[0]).missing.length
          ? button('Download filled VES template (.xlsx)', async function () {
            try {
              await buildFilledVesTemplate(doc);
            } catch (e) {
              S.toast('Could not write the VES template: ' + e.message, 'error');
            }
          }, { variant: 'ghost' }) : null,
      ]),
    ]));

    if (doc.header.length) {
      nodes.push(card('Header fields', [
        S.table([
          { key: 'name', label: 'Field' },
          { key: 'value', label: 'Value' },
          { key: 'confidence', label: 'Confidence', align: 'right',
            format: function (v) { return v.toFixed(2); } },
        ], doc.header, {
          rowClass: function (row) { return row.needs_review ? 'row-warn' : ''; },
        }),
      ]));
    }

    doc.tables.forEach(function (table, index) {
      nodes.push(card(table.title, [
        S.table(table.columns.map(function (column, i) {
          return { key: String(i), label: column || ('Column ' + (i + 1)) };
        }), table.rows, {
          rowClass: function (row, i) {
            return C.confidenceForRow(table, i) < C.REVIEW_THRESHOLD ? 'row-warn' : '';
          },
        }),
        el('p.muted', table.rows.length + ' ' + S.plural(table.rows.length, 'row') +
          ' read from table ' + (index + 1) + '.'),
      ]));
    });

    nodes.push(card('Needs a human', [
      items.length
        ? el('ul', items.map(function (item) { return el('li', item); }))
        : el('div.callout.callout-ok', el('p',
          'Nothing flagged: every value was read with high confidence. Spot ' +
          'check it anyway before it becomes a report.')),
      el('p.muted', 'Correct the flagged values in the review workbook, then ' +
        'upload the corrected sheet on the page that needs it. Extraction ' +
        'never writes into the project on its own.'),
    ]));
    nodes.push(nextStep('Blank templates for the field team are on the ' +
      'Templates page.', 'Templates', 'templates'));
    return nodes;
  };

  /* --- water points --------------------------------------------------------- */

  /* The lookup is the only thing in the application that leaves the machine,
   * so it is always a button the operator presses, never something the page
   * does on its own. Failure is expected in the field and is not an error
   * state: the CSV path below does the whole job offline.
   *
   * ``spec.clip`` decides what the returned inventory means. A site lookup
   * clips to the circle the operator asked for, so the functionality totals
   * describe that radius and nothing else. The national pull does not: its
   * bounding box deliberately overhangs into Guinea and Liberia, and the
   * chiefdom join — not a distance — is what discards the fringe. */
  async function lookUpWaterPoints(node, spec) {
    try {
      await S.withBusy(node.closest('.card') || $('#page-host'),
        'Querying the Water Point Data Exchange…', async function () {
          var raw = await C.fetchWaterPoints(spec.lat, spec.lon, spec.radiusM,
            { limit: spec.limit });
          /* the cap is on rows returned by the query, so it has to be judged
           * before any of them are filtered out */
          derived.waterPointsCapped = !!(spec.limit && raw.length >= spec.limit);
          var skipped = [];
          var points = C.parseWpdxRecords(raw, skipped);
          derived.waterPointsSkipped = skipped;
          if (spec.clip) {
            points = C.pointsWithin(points, spec.lat, spec.lon, spec.radiusM);
          }
          derived.waterPoints = points;
          derived.waterPointsSource = spec.label;
          derived.waterPointsRadius = spec.clip ? spec.radiusM : null;
          derived.waterPointsCentre = spec.clip ? { lat: spec.lat, lon: spec.lon } : null;
          S.toast(points.length
            ? S.thousands(points.length) + ' water points read from WPdx+.'
            : 'WPdx+ has no mapped water point in that area.',
          points.length ? 'ok' : 'warn');
        });
    } catch (e) {
      S.toast(e.message + ' The CSV upload works offline.', 'error');
    }
    render();
  }

  function waterPointSourceNote() {
    /* What the reader threw away belongs next to what it kept. An export that
     * is half unusable and a complete one both come back as a number of water
     * points, and that number is what decides whether a community here reads
     * as served or unserved.
     *
     * The count and the discards are reported independently, because the case
     * that matters most is the one where they disagree hardest: a BOM'd CSV
     * whose first column arrives as "\ufefflat_deg" loses every coordinate, so
     * the page has nothing to count and everything to explain. Hanging the
     * whole note on points.length hid the explanation in exactly that case and
     * left "no water points near this site" - the opposite of what the export
     * says. */
    var points = derived.waterPoints || [];
    var skipped = derived.waterPointsSkipped || [];
    if (!points.length && !skipped.length) return null;
    var source = derived.waterPointsSource ?
      ' (' + derived.waterPointsSource + ')' : '';
    return el('div', [
      points.length ? el('p.muted', [
        S.thousands(points.length) + ' water points loaded' + source + '. ' +
        C.phrase('maps.credit_water_points') + '.',
      ]) : el('p.muted', [
        'No usable water point came back from this inventory' + source + '. ' +
        C.phrase('maps.credit_water_points') + '.',
      ]),
      skipped.length ? el('p.muted', skipped.map(function (flag) {
        return flag.message;
      }).join(' ')) : null,
    ].filter(Boolean));
  }

  /* The radius the water points held were searched within: a site lookup's
   * own, which it clipped them to, else the box's (a CSV or the national
   * pull covers any radius). The box changed after a lookup used to be
   * quoted over the points the lookup kept, so the desk study said "no
   * water point within 2,000 m" beside a borehole 1.5 km off that a 500 m
   * lookup never loaded. The Python app quotes the lookup's radius too. */
  function waterPointsSearchRadius() {
    var held = derived.waterPointsRadius;
    return held === null || held === undefined
      ? store.get('waterpoints.radius', C.DEFAULT_SEARCH_RADIUS_M) : held;
  }

  /* How far round `site` ({lat, lon}) the water points held were looked up,
   * for the survey plan: a lookup's radius, less how far the site now lies
   * from where the lookup was centred; null where they are not cut to a
   * circle round the site. app/views/site_maps._water_points_searched. */
  function waterPointsSearched(site) {
    var held = derived.waterPointsRadius, centre = derived.waterPointsCentre;
    if (held === null || held === undefined || !derived.waterPoints) return null;
    if (!centre || !site) return held;
    return Math.max(0, held - C.geodesicDistanceM(centre.lat, centre.lon, site.lat, site.lon));
  }

  PAGES.waterpoints = function () {
    var latlon = siteLatLon();
    var points = derived.waterPoints || [];
    var radius = store.get('waterpoints.radius', C.DEFAULT_SEARCH_RADIUS_M);
    var searched = waterPointsSearchRadius();
    var nodes = [
      pageHead('Water points', 'Before drilling a new borehole, check what is ' +
        'already there. A broken improved source nearby is usually cheaper to ' +
        'rehabilitate; a working one inside the service radius may already serve ' +
        'the community.'),
      card('Water point inventory', [
        el('p.muted', 'Look the area up live in the Water Point Data Exchange ' +
          '(WPdx+), or upload an export as CSV. The lookup is the only request ' +
          'this application ever makes; everything else runs offline, and a ' +
          'CSV brought in the field needs no connection at all.'),
        field('Search radius around the site (m)',
          S.numberInput(radius, function (value) {
            store.set('waterpoints.radius',
              S.clamp(Number(value) || C.DEFAULT_SEARCH_RADIUS_M, 100, 25000));
            render();
          }, { min: 100, max: 25000, step: 250 }),
          'Existing working sources inside ' + Math.round(C.SERVICE_RADIUS_M) +
          ' m are treated as already serving the site.'),
        el('div.btn-row', [
          button('Look up water points', function (event) {
            if (!latlon) {
              S.toast('Enter the site GPS position on the Site page first.', 'warn');
              return;
            }
            lookUpWaterPoints(event.target, {
              lat: latlon.lat, lon: latlon.lon, radiusM: radius, limit: 5000,
              clip: true,
              label: 'live WPdx+, ' + Math.round(radius) + ' m around the site',
            });
          }, { disabled: !latlon,
            title: latlon ? 'Query WPdx+ for this site'
              : 'Needs the site GPS position' }),
          button('Upload WPdx CSV', async function () {
            var file = await S.pickFile('.csv,text/csv');
            if (!file) return;
            try {
              var text = await S.readFile(file, 'text');
              var csvSkipped = [];
              derived.waterPoints = C.parseWpdxRecords(S.parseCsv(text), csvSkipped);
              derived.waterPointsSkipped = csvSkipped;
              derived.waterPointsSource = file.name;
              derived.waterPointsCapped = false;
              derived.waterPointsRadius = null; derived.waterPointsCentre = null;
              S.toast(derived.waterPoints.length + ' water points read.', 'ok');
              render();
            } catch (e) {
              S.toast('Could not read that CSV: ' + e.message, 'error');
            }
          }, { variant: 'ghost' }),
          points.length ? button('Clear', function () {
            derived.waterPoints = null; derived.waterPointsSource = null;
            derived.waterPointsCapped = false; derived.waterPointsRadius = null;
            derived.waterPointsCentre = null; derived.waterPointsSkipped = null; render();
          }, { variant: 'ghost' }) : null,
        ]),
        !latlon ? el('p.muted', 'The live lookup needs the site GPS position; ' +
          'set it on the Site page. A CSV export can be analysed without one.') : null,
        derived.waterPointsCapped ? el('div.callout.callout-warn', el('p',
          'The lookup hit its row cap, so this is a partial slice of the area. ' +
          'Narrow the radius, or use a filtered CSV export for a complete, ' +
          'reproducible analysis.')) : null,
        searched !== radius ? el('p.muted', { 'data-searched': String(searched) },
          'These water points were looked up within ' + S.thousands(Math.round(searched)) +
          ' m of the site, and everything below speaks of that radius: press Look up water points ' +
          'to search ' + S.thousands(Math.round(radius)) + ' m.') : null,
        waterPointSourceNote(),
      ]),
    ];

    if (!points.length) return nodes;

    var summary = C.functionalitySummary(points);
    nodes.push(card('Functionality', [
      S.statRow([
        S.stat('Total mapped', S.thousands(summary.total)),
        S.stat('Functional', S.thousands(summary.functional)),
        S.stat('Non-functional', S.thousands(summary.non_functional)),
        S.stat('Functional rate', summary.functional_rate !== null
          ? summary.functional_rate.toFixed(0) + '%' : '—',
          summary.unknown + ' of unknown status'),
      ]),
    ]));

    if (latlon) {
      var decision = C.rehabVsDrill(points, latlon.lat, latlon.lon,
        { searchRadiusM: searched });
      var tone = decision.recommendation === C.DRILL_NEW ? '.callout-ok'
        : (decision.recommendation === C.ASSESS_REHAB ? '.callout-warn' : '.callout');
      var pointColumns = [
        { key: 'distance_m', label: 'Distance (m)', align: 'right',
          format: function (v) { return Math.round(v); } },
        { key: 'source', label: 'Source' },
        { key: 'technology', label: 'Technology' },
        { key: 'status_text', label: 'Status' },
        { key: 'functional', label: 'Functional',
          format: function (v) {
            return S.badge(v === true ? 'yes' : (v === false ? 'no' : 'unknown'),
              v === true ? 'ok' : (v === false ? 'bad' : null));
          } },
        { key: 'improved', label: 'Improved',
          format: function (v) { return v ? 'yes' : 'no'; } },
        { key: 'installed', label: 'Installed', align: 'right' },
      ];
      nodes.push(card('Rehabilitate or drill?', [
        el('div.callout' + tone, [
          el('p', el('strong', decision.headline)),
          el('p', decision.rationale),
        ]),
        charts.figure(charts.siteMap({
          title: 'Water points near the site', fit: 'points',
          site: { lon: latlon.lon, lat: latlon.lat, label: siteLabel() },
          points: decision.nearby.slice(0, 200).map(function (p) {
            return { lon: p.lon, lat: p.lat, shape: 'o', size: 6,
              label: [p.technology || p.source, p.status_text].filter(Boolean).join(', '),
              colour: p.functional === true ? charts.mapPalette().good
                : (p.functional === false ? charts.mapPalette().critical
                  : charts.mapPalette().muted) };
          }),
          key: [
            { label: 'Functional', kind: 'point', colour: charts.mapPalette().good },
            { label: 'Non-functional', kind: 'point', colour: charts.mapPalette().critical },
            { label: 'Unknown', kind: 'point', colour: charts.mapPalette().muted },
          ],
          credits: [C.phrase('maps.credit_water_points')],
        }), 'Mapped water points around the proposed site',
          { filename: 'water_points' }) ||
          el('div.callout.callout-bad', el('p', C.outsideCountrySentence(latlon.lat, latlon.lon))),
      ]));

      if (decision.rehab_candidates.length) {
        nodes.push(card('Rehabilitation candidates', [
          el('p.muted', 'Broken improved sources inside the search radius, ' +
            'nearest first. Assess why each failed before committing to a new ' +
            'borehole: a failed pump is usually worth rehabilitating, a dry or ' +
            'collapsed hole is not.'),
          S.table(pointColumns, decision.rehab_candidates.slice(0, 30)),
        ]));
      }

      nodes.push(card('All water points in range', [
        decision.nearby.length
          ? S.table(pointColumns, decision.nearby.slice(0, 100))
          : S.empty('Nothing mapped within ' + Math.round(searched) + ' m of the site.'),
        decision.nearby.length > 100
          ? el('p.muted', 'Showing the nearest 100 of ' +
            S.thousands(decision.nearby.length) + '.') : null,
      ]));
    } else {
      nodes.push(S.empty('Enter the site GPS position on the Site page to get a ' +
        'rehabilitate-or-drill recommendation.',
        button('Site & maps', function () { goto('site'); }, { variant: 'ghost' })));
    }
    nodes.push(nextStep('The same inventory ranks whole districts by people ' +
      'per functional water point.', 'Coverage gap', 'coverage'));
    return nodes;
  };

  /* --- coverage gap --------------------------------------------------------- */

  var COVERAGE_LIMIT = 200000;

  PAGES.coverage = function () {
    var level = store.get('coverage.level', 'district');
    var points = derived.waterPoints || [];
    var nodes = [
      pageHead('Coverage gap', 'Where the next borehole does the most good: ' +
        'population per functional water point, by district or by chiefdom, ' +
        'joining the 2015 census with the water point inventory.'),
      card('Resolution', [
        el('div.chips', [
          el('button.chip' + (level === 'district' ? '.active' : ''), {
            type: 'button', onclick: function () { store.set('coverage.level', 'district'); render(); },
          }, 'District'),
          el('button.chip' + (level === 'chiefdom' ? '.active' : ''), {
            type: 'button', onclick: function () { store.set('coverage.level', 'chiefdom'); render(); },
          }, 'Chiefdom'),
        ]),
        waterPointSourceNote() || el('p.muted',
          'Coverage needs a national or regional water point inventory. Fetch ' +
          'one from WPdx+, or upload a CSV export on the Water points page.'),
        el('div.btn-row', [
          button('Fetch national water points', function (event) {
            /* a bounding box around the country's centre; the cap is high
             * because a national pull - plus the box's Guinea and Liberia
             * fringe, which the chiefdom join discards - is tens of thousands
             * of points */
            lookUpWaterPoints(event.target, {
              lat: 8.46, lon: -11.79, radiusM: 300000.0, limit: COVERAGE_LIMIT,
              clip: false,
              label: 'live WPdx+, national',
            });
          }),
          button('Water points page', function () { goto('waterpoints'); },
            { variant: 'ghost' }),
          points.length ? button('Clear', function () {
            derived.waterPoints = null; derived.waterPointsSource = null;
            derived.waterPointsCapped = false; derived.waterPointsRadius = null;
            derived.waterPointsCentre = null; derived.waterPointsSkipped = null; render();
          }, { variant: 'ghost' }) : null,
        ]),
        derived.waterPointsCapped ? el('div.callout.callout-warn', el('p',
          'The national pull hit the ' + S.thousands(COVERAGE_LIMIT) +
          '-row cap, so the ranking may be partial. Prefer a filtered WPdx CSV ' +
          'export for a complete, reproducible analysis.')) : null,
      ]),
    ];
    if (!points.length) return nodes;

    var polys = polygons();
    var chiefdomDistrict = C.loadChiefdomDistrict();
    var rows, features, valueFor, nameFor, title;

    /* One page, one population. The map and the ranking below used the 2015
     * census while the planning view a card further down projected it forward,
     * so the same chiefdom appeared twice on one screen with two different
     * numbers of people in it and nothing saying which was which. The census
     * is a decade old; the figure anybody quotes should be for the year they
     * are planning in, and it should say so. The rate is uniform, so this
     * moves the magnitudes rather than the ranking - which is exactly why the
     * unlabelled version was so easy to read straight past. */
    var coverageYear = Math.max(
      store.get('coverage.year', new Date().getFullYear()), C.CENSUS_YEAR);
    var coverageRate = store.get('coverage.rate',
      Math.round(C.DEFAULT_GROWTH_RATE * 10000) / 100) / 100;

    var areaPopulation, censusPopulation, grouped, unplaced;
    if (level === 'district') {
      var counted = C.countPointsByDistrict(points, polys, chiefdomDistrict);
      censusPopulation = C.loadDistrictPopulation();
      var districtProjection = C.projectPopulation(
        censusPopulation, coverageYear, { rate: coverageRate });
      areaPopulation = districtProjection.projected;
      var projection = districtProjection.projection;
      grouped = C.groupPointsByDistrict(points, polys, chiefdomDistrict).grouped;
      rows = C.coverageRows(areaPopulation, counted.counts);
      unplaced = counted.unassigned;
      var byDistrict = {};
      rows.forEach(function (r) { byDistrict[r.name] = r.people_per_point; });
      features = (mapLayers().chiefdomBoundaries || {}).features || [];
      /* null is an area nothing is known about; Infinity is a mapped area with
       * no functional source in it, which is the worst case rather than a
       * missing one. They were both null, so the areas most in need were the
       * same grey as the areas nobody has a figure for. */
      valueFor = function (feature) {
        var name = (feature.properties || {}).name;
        var district = chiefdomDistrict[name];
        if (!(district in byDistrict)) return null;
        var v = byDistrict[district];
        return v === null || v === undefined ? Infinity : v;
      };
      nameFor = function (feature) { return (feature.properties || {}).name; };
      title = 'People per functional water point, by district (' +
        coverageYear + ')';
    } else {
      var pop = C.chiefdomPopulation();
      var counts = C.countPointsByChiefdom(points, polys, pop.population);
      censusPopulation = pop.population;
      var chiefdomProjection = C.projectPopulation(
        censusPopulation, coverageYear, { rate: coverageRate });
      areaPopulation = chiefdomProjection.projected;
      projection = chiefdomProjection.projection;
      grouped = C.groupPointsByChiefdom(points, polys, pop.population).grouped;
      rows = C.chiefdomCoverageRows(areaPopulation, counts.counts, chiefdomDistrict);
      unplaced = counts.unassigned;
      var byChiefdom = {};
      rows.forEach(function (r) { byChiefdom[r.name] = r.people_per_point; });
      features = (mapLayers().chiefdomBoundaries || {}).features || [];
      valueFor = function (feature) {
        var name = (feature.properties || {}).name;
        if (!(name in byChiefdom)) return null;
        var v = byChiefdom[name];
        return v === null || v === undefined ? Infinity : v;
      };
      nameFor = function (feature) { return (feature.properties || {}).name; };
      title = 'People per functional water point, by chiefdom (' +
        coverageYear + ')';
    }

    var stats = C.coverageStats(rows);
    var sources = [C.phrase('maps.credit_water_points'), C.phrase('maps.credit_population')];
    nodes.push(card('Headline', [
      S.statRow([
        S.stat('Areas', String(stats.n_areas)),
        S.stat('With no functional source', String(stats.n_no_source),
          'ranked worst by definition'),
        S.stat('Worst measurable', stats.worst_served_people_per_point
          ? S.thousands(Math.round(stats.worst_served_people_per_point)) : '—',
          stats.worst_served_area || ''),
        S.stat('National average', stats.national_people_per_point
          ? S.thousands(Math.round(stats.national_people_per_point)) : '—',
          'people per functional point'),
      ]),
      charts.figure(charts.choropleth({
        features: features, value: valueFor, name: nameFor,
        title: title, legendTitle: 'People per functional water point',
        classes: C.loadServiceClasses(),
        /* the chiefdoms of one district are one colour in the district view,
         * and a border between them would say that something changes there */
        borders: level === 'district' ? ['district'] : ['chiefdom', 'district'],
        credits: sources,
      }), title, { filename: 'coverage_' + level }),
      el('p.muted', projection.note),
      el('p.muted', sources.join('. ') + '.'),
    ]));

    /* the census figures, not the projected ones: planningCard projects them
     * itself from the same year and rate, and projecting twice would compound */
    nodes.push(planningCard(censusPopulation, grouped, level));

    var rankedColumns = [
      { key: 'rank', label: 'Rank', align: 'right' },
      { key: 'name', label: level === 'district' ? 'District' : 'Chiefdom' },
      level === 'chiefdom' ? { key: 'district', label: 'District' } : null,
      { key: 'population', label: 'Population ' + coverageYear, align: 'right',
        format: function (v) { return S.thousands(Math.round(v)); } },
      { key: 'water_points', label: 'Mapped points', align: 'right' },
      { key: 'functional_points', label: 'Functional', align: 'right' },
      { key: 'people_per_point', label: 'People per point', align: 'right',
        format: function (v) {
          return v === null ? 'no functional source' : S.thousands(Math.round(v));
        } },
    ].filter(Boolean);

    var leftOut = { points: S.thousands((unplaced || []).length), n: (unplaced || []).length };
    nodes.push(card('Ranked need', [
      S.table(rankedColumns, rows.slice(0, TABLE_ROWS_SHOWN), {
        rowClass: function (row) {
          return row.functional_points === 0 ? 'row-bad'
            : (row.rank <= 5 ? 'row-warn' : '');
        },
      }),
      tableTail(rows, rankedColumns, 'coverage_' + level + '.csv'),
      /* A point that lands in no area is left out of every area's ratio, so
       * the ranking above is computed as though it were not there, and the
       * areas it belonged to rank worse than the data supports. The
       * Streamlit app has always said how many went; this page ranked the
       * country without them and said nothing, so the same inventory read as
       * more complete here than it was. */
      unplaced && unplaced.length ? el('p.muted', level === 'district'
        ? C.phrase('coverage.unplaced_district', leftOut)
        : C.phrase('coverage.unplaced_chiefdom', leftOut)) : null,
      el('p.muted', C.phrase('coverage.boundaries') + (level === 'district' ? ''
        : ' ' + C.phrase('coverage.chiefdoms_counted'))),
    ].filter(Boolean)));
    nodes.push(allocationCard(rows, level));
    return nodes;
  };

  /* Where to drill next, within a budget (PLAN.md step 6.1). The boreholes
   * are priced as the Costing page prices its borehole, sampled once more
   * with the depth held at the estimate's and no dry hole drawn: the range
   * of models and the odds at the survey's first-ranked point belong to one
   * site, and the allocation gives every area its own odds. Kept with the
   * estimate it belongs to, so a page drawn again does not sample it again. */
  var allocationCostHeld = new WeakMap();

  function allocationCost() {
    var estimate = derived.estimate;
    if (!estimate || !derived.costInputs) return null;
    var cfg = config();
    var settings = cfg.cost_range.seed + '|' + cfg.cost_range.samples;
    var held = allocationCostHeld.get(estimate);
    if (held && held.settings === settings) return held.cost;
    var cost = C.sampleCost(derived.costInputs, derived.costRates,
      Object.assign({}, costingOptions(), { config: cfg }));
    allocationCostHeld.set(estimate, { settings: settings, cost: cost });
    return cost;
  }

  /* The areas of the ranking above, at the population of the year planned
   * for, chosen between for the budget typed. The budget and the access
   * costs are kept with the year and the growth rate. */
  function allocationCard(rows, level) {
    var heading = C.phrase('allocation.heading');
    var cost = allocationCost();
    if (!cost) {
      return card(heading, [
        el('p', C.phrase('allocation.no_estimate')),
        el('div.btn-row', button('Costing & BoQ', function () { goto('costing'); },
          { variant: 'ghost' })),
      ]);
    }
    var budget = store.get('coverage.budget', null);
    var accessKey = 'coverage.access_' + level;
    var access = store.get(accessKey, {}) || {};
    var nodes = [
      el('div.field-row', [
        field(C.phrase('allocation.col_budget'), S.numberInput(budget, function (v) {
          store.set('coverage.budget', v === null || v === undefined ? null : Number(v));
          render();
        }, { min: 0, step: 10000 })),
      ]),
    ];
    if (!(typeof budget === 'number' && budget > 0)) {
      nodes.push(el('p.muted', C.phrase('allocation.no_budget')));
      return card(heading, nodes);
    }
    var chosen;
    try {
      chosen = C.allocate(rows, budget, cost, { level: level, access: access, config: config() });
    } catch (e) {
      nodes.push(el('div.callout.callout-bad', el('p', String(e && e.message || e))));
      return card(heading, nodes);
    }
    var text = C.allocationText(chosen);
    nodes.push(el('p.muted', text[0]));
    nodes.push(el('div.callout', el('p', text[1])));
    text.slice(2).forEach(function (line) { nodes.push(el('p', line)); });
    var header = C.allocationHeader(chosen);
    var table = C.allocationRows(chosen).map(function (cells, i) {
      return { cells: cells, id: chosen.candidates[i].id, chosen: chosen.candidates[i].chosen };
    });
    var columns = header.map(function (label, k) {
      return { key: function (row) { return row.cells[k]; }, label: label };
    });
    /* an access cost per area, per attempt; blank, the default, is none */
    columns.push({ label: C.phrase('allocation.col_access'), key: function (row) {
      return S.numberInput(Object.prototype.hasOwnProperty.call(access, row.id) ? access[row.id] : null,
        function (v) {
          var next = Object.assign({}, store.get(accessKey, {}) || {});
          if (v === null || v === undefined || !(Number(v) > 0)) delete next[row.id];
          else next[row.id] = Number(v);
          store.set(accessKey, next);
          render();
        }, { min: 0, step: 100 });
    } });
    nodes.push(S.table(columns, table.slice(0, TABLE_ROWS_SHOWN), {
      rowClass: function (row) { return row.chosen ? 'row-ok' : ''; },
    }));
    C.allocationBasisText(chosen).forEach(function (line) { nodes.push(el('p.muted', line)); });
    var hidden = table.length - Math.min(table.length, TABLE_ROWS_SHOWN);
    nodes.push(el('div.btn-row', [
      el('p.muted', hidden ? 'Showing ' + TABLE_ROWS_SHOWN + ' of ' + S.thousands(table.length) +
        '. The ' + S.thousands(hidden) + ' not shown come after these; download the table for all of them.'
        : 'Showing all ' + S.thousands(table.length) + '.'),
      button(C.phrase('allocation.download'), function () {
        S.download(C.phrase('allocation.csv_name'), C.allocationCsv(chosen), 'text/csv');
      }, { variant: 'ghost' }),
    ]));
    return card(heading, nodes);
  }

  /* A long table is cut short on screen so the page stays readable, which is
   * fine until nobody says so. This is the ranking that decides where to drill
   * next: 207 chiefdoms shown as 60 looks like the whole country, and the
   * areas that fall off the end are by definition the ones already doing
   * worst. Say how many are not shown, and hand over the whole set as a file
   * so the cut is a display choice rather than a limit on the answer. */
  var TABLE_ROWS_SHOWN = 60;

  function tableTail(rows, columns, filename) {
    if (!rows.length) return null;
    var hidden = rows.length - Math.min(rows.length, TABLE_ROWS_SHOWN);
    return el('div.btn-row', [
      hidden ? el('p.muted', 'Showing ' + TABLE_ROWS_SHOWN + ' of ' +
        S.thousands(rows.length) + '. The ' + S.thousands(hidden) +
        ' not shown rank below these; download the table for all of them.')
        : el('p.muted', 'Showing all ' + S.thousands(rows.length) + '.'),
      button('Download table (.csv)', function () {
        S.download(filename, S.toCsv(rows.map(function (row) {
          var out = {};
          columns.forEach(function (col) { out[col.label] = row[col.key]; });
          return out;
        }), columns.map(function (col) { return col.label; })), 'text/csv');
      }, { variant: 'ghost' }),
    ].filter(Boolean));
  }

  /* The census is a decade old and the survey behind each point is older
   * than it looks. Both halves of "people per functional point" are staler
   * than the phrase suggests, so both are made visible here rather than
   * folded into a figure that reads as current. */
  function planningCard(population, grouped, level) {
    var thisYear = new Date().getFullYear();
    var year = Math.max(store.get('coverage.year', thisYear), C.CENSUS_YEAR);
    var ratePercent = store.get('coverage.rate',
      Math.round(C.DEFAULT_GROWTH_RATE * 10000) / 100);
    var out = C.planningRows(population, grouped || {},
      { asOfYear: year, rate: ratePercent / 100 });
    var stats = C.planningStats(out.rows, out.projection);
    var unit = level === 'district' ? 'district' : 'chiefdom';

    var nodes = [
      el('div.field-row', [
        field('Plan for year', S.numberInput(year, function (v) {
          store.set('coverage.year', Math.max(Number(v) || thisYear,
            C.CENSUS_YEAR));
          render();
        }, { min: C.CENSUS_YEAR, max: 2050, step: 1 }),
        'A people-per-point figure without a year attached is a wrong ' +
        'number nobody notices'),
        field('Annual population growth (%)',
          S.numberInput(ratePercent, function (v) {
            store.set('coverage.rate', v === null || v === undefined
              ? Math.round(C.DEFAULT_GROWTH_RATE * 10000) / 100 : Number(v));
            render();
          }, { min: 0, max: 10, step: 0.1 }),
        'The default is the rate implied by the 2004 and 2015 census totals'),
      ]),
      el('p.muted', out.projection.note),
      S.statRow([
        S.stat('Population ' + year, S.thousands(Math.round(stats.population)),
          '+' + S.thousands(Math.round(stats.population -
            stats.census_population)) + ' since the census'),
        S.stat('People per point', stats.national_people_per_point
          ? S.thousands(Math.round(stats.national_people_per_point)) : '—',
        'over every functional point'),
        S.stat('...recent surveys only', stats.national_people_per_recent_point
          ? S.thousands(Math.round(stats.national_people_per_recent_point)) : '—',
        'the gap is the size of the assumption'),
      ]),
    ];
    if (stats.n_stale_areas) {
      nodes.push(el('div.callout.callout-warn', el('p',
        stats.n_stale_areas + ' ' + S.plural(stats.n_stale_areas, unit) +
        (stats.n_stale_areas === 1 ? ' rests' : ' rest') + ' on surveys more than ' +
        C.AGEING_YEARS + ' years old: ' +
        stats.stale_areas.slice(0, 8).join(', ') +
        (stats.n_stale_areas > 8 ? '…' : '') +
        (stats.n_stale_areas === 1
          ? '. Its coverage figures describe the year it was surveyed, not this one.'
          : '. Their coverage figures describe the year they were surveyed, ' +
            'not this one.'))));
    }
    if (!stats.n_seasonality_recorded) {
      nodes.push(el('div.callout', el('p', 'None of these ' +
        S.thousands(stats.n_seasonality_unknown) + ' functional points ' +
        'records how many months of the year it yields water, so dry-season ' +
        'service cannot be separated from wet-season service. Silence is not ' +
        'a year-round supply.')));
    } else {
      nodes.push(el('p.muted', S.thousands(stats.n_seasonality_recorded) +
        ' points record their seasonality and ' +
        S.thousands(stats.n_seasonality_unknown) + ' do not, so the ' +
        'dry-season columns below are a band between counting the ' +
        'unrecorded ones and not counting them.'));
    }
    var planningColumns = [
      { key: 'rank', label: 'Rank', align: 'right' },
      { key: 'name', label: level === 'district' ? 'District' : 'Chiefdom' },
      { key: 'population', label: 'Population ' + year, align: 'right',
        format: function (v) { return S.thousands(Math.round(v)); } },
      { key: 'functional_points', label: 'Functional', align: 'right' },
      { key: 'recent_functional_points', label: 'Surveyed lately',
        align: 'right' },
      { key: 'people_per_point', label: 'People per point', align: 'right',
        format: function (v) {
          return v === null ? 'no functional source' : S.thousands(Math.round(v));
        } },
      { key: 'people_per_recent_point', label: '…recent only', align: 'right',
        format: function (v) {
          return v === null ? '—' : S.thousands(Math.round(v));
        } },
      { key: 'freshness', label: 'Survey',
        format: function (v) { return v.label; } },
      { key: 'seasonal', label: 'Year-round / seasonal',
        format: function (v) {
          return v.n_year_round + ' / ' + v.n_seasonal +
            (v.n_unknown ? ' (' + v.n_unknown + ' unasked)' : '');
        } },
      { key: 'seasonal', label: 'Dry-season people / point', align: 'right',
        format: function (v) { return C.seasonalBandText(v); } },
    ];
    nodes.push(S.table(planningColumns, out.rows.slice(0, TABLE_ROWS_SHOWN), {
      rowClass: function (row) {
        return row.freshness.state === 'stale' ? 'row-warn' : '';
      },
    }));
    /* the freshness and seasonality columns are objects, so they are flattened
     * to the same words the table shows rather than exported as [object Object] */
    nodes.push(tableTail(out.rows.map(function (row) {
      return Object.assign({}, row, {
        freshness: row.freshness ? row.freshness.label : '',
        seasonal: row.seasonal ? C.seasonalBandText(row.seasonal) : '',
      });
    }), planningColumns.filter(function (col) {
      return col.label !== 'Year-round / seasonal';
    }), 'coverage_planning_' + level + '.csv'));
    return card('Planning view: how current is this?', nodes.filter(Boolean));
  }

  /* --- portfolio ------------------------------------------------------------ */

  /* A saved project, whichever of the two applications wrote it.
   *
   * The browser app saves JSON and the Streamlit app saves YAML, but both
   * carry the same headline ``summary`` block, so a programme can pool files
   * from both. An older file without a summary falls back to its site inputs,
   * which is all the map and the status column need. */
  function summaryFromProjectFile(name, text) {
    return projectFileEntry(name, text).summary;
  }

  /* A saved project file's summary, its ledger of predictions and
   * outcomes (PLAN.md step 5.1) and its works record (step 6.3, null where
   * it carries none), from either app's file. */
  function projectFileEntry(name, text) {
    var payload;
    if (/\.ya?ml$/i.test(name)) {
      payload = S.parseYaml(text);
    } else {
      payload = JSON.parse(text);
    }
    if (!payload || typeof payload !== 'object') throw new Error('not a project file');
    return { summary: summaryFromPayload(payload),
      ledger: C.cleanLedger(C.migratePayload(payload).ledger), works: C.cleanWorks(payload.works) };
  }

  function summaryFromPayload(payload) {
    var summary = payload.summary;
    if (summary && typeof summary === 'object' && Object.keys(summary).length) {
      return summary;
    }
    var state = payload.state;
    if (!state || typeof state !== 'object') throw new Error('not a project file');
    if (state.site) {                                   /* browser project file */
      return {
        community: state.site.community, district: state.site.district,
        chiefdom: state.site.chiefdom, easting: state.site.easting,
        northing: state.site.northing, utm_zone: state.site.utm_zone,
      };
    }
    return {                                          /* Streamlit project file */
      community: state.meta_community, district: state.meta_district,
      chiefdom: state.meta_chiefdom, easting: state.meta_easting,
      northing: state.meta_northing,
      utm_zone: Number(String(state.meta_zone || '29N').replace(/N$/i, '')) || 29,
    };
  }

  /* --- the asset registry --------------------------------------------------
   * A drilling project ends; the borehole does not. Everything on this page
   * is about the second twenty years: a stable identifier, an append-only
   * history recorded at the wellhead with no signal, and what that history
   * says is true today. Nothing is assumed working.
   * ---------------------------------------------------------------------- */

  /* The symbol as a PNG data URL, drawn on a canvas rather than through the
   * toolkit's own PNG writer: the browser already has an encoder, and the
   * bytes only have to be a valid image - the modules themselves are what
   * parity holds to the Python side. */
  function qrDataUrl(text, options) {
    var opts = options || {};
    var code = C.qrEncode(text, { ecc: opts.ecc || 'H' });
    var scale = opts.scale || 8, border = opts.border === undefined ? 4 : opts.border;
    var size = (code.size + 2 * border) * scale;
    var canvas = document.createElement('canvas');
    canvas.width = canvas.height = size;
    var ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, size, size);
    ctx.fillStyle = '#000000';
    for (var row = 0; row < code.size; row++) {
      for (var col = 0; col < code.size; col++) {
        if (code.modules[row][col]) {
          ctx.fillRect((col + border) * scale, (row + border) * scale, scale, scale);
        }
      }
    }
    return { dataUrl: canvas.toDataURL('image/png'), mime: 'image/png',
      width: size, height: size };
  }

  /* The stored record if there is one, otherwise a draft from the project.
   * A draft carries no events: a borehole is commissioned by somebody
   * deciding it is, on a day, not by opening a page. Either carries the
   * rising main of the project's design as the design now stands, whose
   * interval the routine inspection is due by (PLAN.md step 7.3). */
  function currentAsset() {
    var stored = store.get('asset');
    var record = (stored ? C.assetFromDict(stored) : null) || C.assetFromProject(projectState());
    return record ? C.assetWithRisingMain(record, derived.design ? derived.design.rising_main
      : null) : null;
  }

  function saveAsset(asset) {
    store.set('asset', asset);
    render();
  }

  PAGES.registry = function () {
    var asset = mergeQueuedReports(currentAsset());
    var nodes = [
      pageHead('Asset registry', 'A drilling project ends; the borehole does ' +
        'not. This page holds the other half: a stable identifier that ' +
        'outlives the project file, the maintenance history recorded against ' +
        'it, and what that history says is true today. Nothing here is ' +
        'assumed — a borehole nobody has reported on is not working, it is ' +
        'unknown.'),
    ];

    if (!asset) {
      var placed = store.get('site') || {};
      /* degrees in the two boxes: said in the words the gate uses, rather
       * than that the project has no position */
      var degrees = C.degreesInUtmBoxes(placed.easting, placed.northing);
      nodes.push(card('This borehole', [
        el('div.callout.callout-warn', el('p', degrees
          ? degrees + ' The Site page converts them.'
          : 'This project has no recorded ' +
          'position yet, so it cannot be given an identifier — there would be ' +
          'nothing to find the borehole by. Enter the GPS position on the ' +
          'Site page.')),
        el('div.btn-row', [button('Go to the site page', function () {
          goto('site');
        }, { variant: 'ghost' })]),
      ]));
    } else {
      var state = C.assetState(asset, null, C.serviceSchedule(config()));
      var tone = state.function === 'functional' ? 'ok'
        : (state.function === 'non_functional' ? 'bad' : 'warn');
      nodes.push(itemNode(asset.asset_id, card('This borehole', [
        el('p.asset-id', asset.asset_id),
        el('p.muted', 'The identifier is derived from the position, so two ' +
          'teams at the same wellhead with no connection between them arrive ' +
          'at the same one. The last character is an ISO 7064 MOD 37,36 check ' +
          'character: it catches every single mistyped character and almost ' +
          'every transposition of two adjacent ones.'),
        C.isLegacyAssetId(asset.asset_id)
          ? el('div.callout.callout-warn', el('p', C.validateAssetId(asset.asset_id).reason))
          : null,
        S.statRow([
          S.stat('Status', state.label),
          S.stat('Last sanitary inspection', state.last_inspection || 'never'),
          S.stat('Last routine inspection', state.last_routine_inspection || 'never'),
          S.stat('Last sampled', state.last_sample || 'never'),
          S.stat('Records', String((asset.events || []).length)),
        ]),
        el('div.callout.callout-' + tone, el('p', state.detail)),
        state.days_out_of_service === null || state.days_out_of_service === undefined
          ? null
          : el('p', el('strong', 'Out of service for ' +
            state.days_out_of_service + ' days. Every day counted here is a ' +
            'day the community went back to whatever they used before.')),
        S.checkList(state.due.map(function (item) {
          return {
            level: item.state === 'overdue' ? 'error'
              : (item.state === 'unknown' ? 'warning' : 'info'),
            message: item.detail,
          };
        })),
        /* the routine inspection's interval is the one that differs from
         * borehole to borehole: it follows the design's rising main */
        el('p.muted.rounds-interval', state.due.filter(function (item) {
          return item.key === 'routine_inspection';
        }).map(function (item) {
          return C.phrase('rounds.interval_line', { title: item.title, basis: item.basis });
        }).join(' ')),
        mechanicField(asset),
        pumpField(asset),
        el('div.btn-row', [button('Report on this borehole', function () {
          goto('report', asset.asset_id);
        }, { variant: 'ghost' })]),
      ])));
      if (derived.reportsMerged && derived.reportsMerged.asset_id === asset.asset_id) {
        nodes.push(el('div.callout.callout-ok.reports-merged', el('p',
          derived.reportsMerged.added + ' ' + S.plural(derived.reportsMerged.added, 'report') +
          ' waiting on this phone ' + (derived.reportsMerged.added === 1 ? 'was' : 'were') +
          ' added to this borehole’s history.')));
      }

      var draft = { when: new Date().toISOString().slice(0, 10),
        kind: 'inspection', note: '', by: '', photo: '' };
      nodes.push(card('Record what happened', [
        el('p.muted', 'The history is append-only: a mistake is corrected by ' +
          'recording the correction, so both stay visible. Events are ' +
          'identified by their content, so the same visit written down on two ' +
          'phones merges into one when the project files meet.'),
        el('div.field-row', [
          field('Date', S.textInput(draft.when, function (v) {
            draft.when = String(v).trim();
          }, { placeholder: 'YYYY-MM-DD' }), ''),
          field('What happened', S.selectInput(draft.kind,
            Object.keys(C.EVENT_KINDS).map(function (k) {
              return { value: k, label: C.EVENT_KINDS[k][0] };
            }), function (v) { draft.kind = v; }), ''),
          field('Recorded by', S.textInput('', function (v) {
            draft.by = String(v).trim();
          }, { placeholder: 'Name' }), ''),
        ]),
        field('Note', S.textInput('', function (v) { draft.note = String(v); },
          { placeholder: 'What was found or done' }), ''),
        el('div.btn-row', [
          button('Add to the history', function () {
            if (!/^\d{4}-\d{2}-\d{2}$/.test(draft.when)) {
              S.toast('The date should be written YYYY-MM-DD.', 'warn');
              return;
            }
            var next = Object.assign({}, asset, {
              events: C.mergeEvents(asset.asset_id, asset.events || [], [draft]),
            });
            saveAsset(next);
            S.toast('Recorded.', 'ok');
          }),
        ]),
      ]));

      nodes.push(sanitaryCard(asset));

      if ((asset.events || []).length) {
        nodes.push(card('History', [
          S.table(['Date', 'Event', 'Note', 'Recorded by'],
            asset.events.map(function (e) {
              return [e.when || '(no date)', C.eventLabel(e.kind), e.note || '',
                e.by || ''];
            })),
        ]));
      }

      /* the documents issued about the borehole, which its record keeps
       * (PLAN.md step 8.1) */
      if ((asset.documents || []).length) {
        var readinessWords = C.phraseTable('verification.readiness_words');
        nodes.push(card('Documents issued', [
          el('p.muted', C.phrase('verification.registry_documents')),
          S.table(['Code', 'Document', 'Issued on', 'Readiness'], asset.documents.map(function (r) {
            return [r.code, r.title, r.issued_on, readinessWords[r.readiness]];
          })),
        ]));
      }

      var address = String(config().service.report_url || '');
      var refused = C.checkReportUrl(address);
      nodes.push(card('For the headworks', [
        el('p.muted', 'The plate carries the identifier, the symbol and the ' +
          'facts that do not go out of date.'),
        field('Report address', S.textInput(address, function (v) {
          store.set('config.service.report_url', C.trimField(v));
          render();
        }, { placeholder: 'https://', 'data-report': 'address' }),
        C.phrase('fault_reports.address_help')),
        refused ? el('div.callout.callout-bad.report-address', el('p', refused)) : null,
        el('div.qr-preview', {
          html: C.qrSvg(C.qrEncode(C.qrPayload(asset, refused ? '' : address), { ecc: 'H' }),
            { scale: 3, border: 4 }),
        }),
        el('div.btn-row', [
          button('Identification plate (.docx)', async function (event) {
            await buildAssetDoc('placard', asset, event.target);
          }, { disabled: !!refused }),
          button('Asset record (.docx)', async function (event) {
            await buildAssetDoc('record', asset, event.target);
          }, { variant: 'ghost' }),
        ]),
      ]));
    }

    nodes.push(card('Look up an identifier', [
      el('p.muted', 'Read off a headworks plate. I and L are read as 1, O as ' +
        '0 and U as V, because those are reading mistakes rather than ' +
        'different codes — but a failing check character is refused, since a ' +
        'wrong identifier attaches a repair to somebody else’s borehole.'),
      field('Identifier', S.textInput(store.get('registry.lookup', ''),
        function (v) { store.set('registry.lookup', String(v).trim()); render(); },
        { placeholder: 'SL-WAR-8FEEVKQ-E' }), ''),
      lookupResult(store.get('registry.lookup', '')),
    ]));

    nodes.push(reportsCard(asset));
    nodes.push(registryCard());
    nodes.push(roundsCard(asset));
    nodes.push(survivalCard(asset));
    return nodes;
  };

  /* The pump type and the contractor named on this borehole's record, by
   * which the time to the first failure is grouped (PLAN.md step 7.4).
   * Named here, they travel in the project file. */
  function pumpField(asset) {
    var draft = { pump: asset.pump_type || '', by: asset.installed_by || '' };
    return el('div', [
      el('div.field-row', [
        field('Pump type', S.textInput(draft.pump, function (v) {
          draft.pump = String(v);
        }, { placeholder: 'India Mark II', 'data-survival': 'pump' }),
        'The pump installed, as the handover names it. The curves of how long boreholes ' +
        'keep working are grouped by it.'),
        field('Installed by', S.textInput(draft.by, function (v) {
          draft.by = String(v);
        }, { placeholder: 'Contractor', 'data-survival': 'contractor' }),
        'The contractor who drilled and installed it: the site details’ contractor when ' +
        'the record was drafted, and what is saved here after that.'),
      ]),
      el('div.btn-row', [button('Save the pump and contractor', function () {
        saveAsset(Object.assign({}, asset, { events: asset.events || [],
          pump_type: C.trimField(draft.pump), installed_by: C.trimField(draft.by) }));
        S.toast('Saved on the borehole’s record.', 'ok');
      }, { variant: 'ghost' })]),
    ]);
  }

  /* How long the boreholes keep working (PLAN.md step 7.4): the time from
   * commissioning to the first failure across this borehole and the
   * register, over them all and by pump type, contractor and water
   * chemistry, each as a curve with its band and a table. The day is the
   * page's input, today unless another is written; the engine never reads
   * the clock. */
  function survivalCard(asset) {
    var today = new Date().toISOString().slice(0, 10);
    var when = store.get('survival.date', '') || today;
    var nodes = [
      el('p.muted', C.phrase('survival.intro') + ' The Streamlit app has the same curves ' +
        'on its Asset registry page.'),
      el('div.field-row', [
        field('Analysed as of', S.textInput(when, function (v) {
          store.set('survival.date', String(v).trim());
          render();
        }, { placeholder: 'YYYY-MM-DD', 'data-survival': 'date' }), ''),
      ]),
    ];
    if (C.isoDay(when) === null) {
      nodes.push(el('div.callout.callout-warn', el('p', 'The date should be written ' +
        'YYYY-MM-DD.')));
      return card(C.phrase('survival.heading'), nodes);
    }
    /* this borehole first, so its record, kept in step with the design,
     * is the one read where the register holds the same borehole */
    var assets = (asset ? [asset] : []).concat(registerAssets());
    var result = C.survivalAnalysis(assets, when, config());
    var words = C.survivalText(result);
    nodes.push(el('div.survival-summary', words.summary.map(function (line) {
      return el('p', line);
    })));
    if (!result.n_boreholes) return card(C.phrase('survival.heading'), nodes);
    var sections = [{ by: null, told: words.overall, groups: [result.overall], comparison: [] }]
      .concat(result.groupings.map(function (g, i) {
        return { by: g.by, told: words.groupings[i], groups: g.groups,
          comparison: words.groupings[i].comparison };
      }));
    sections.forEach(function (section) {
      nodes.push(el('h3.survival-group', section.told.heading));
      if (section.by) nodes.push(el('p.muted', section.told.intro));
      if (section.groups.some(function (g) { return g.judged; })) {
        var title = section.by ? C.phrase('survival.figure_by',
          { by: C.phraseTable('survival.by')[section.by] }) : C.phrase('survival.figure_all');
        nodes.push(charts.figure(charts.survivalCurves(section.groups, { title: title }), '',
          { filename: 'survival_' + (section.by || 'all') }));
      }
      section.told.lines.forEach(function (line) { nodes.push(el('p.survival-line', line)); });
      nodes.push(S.table(C.survivalHeader(), C.survivalRows(section.groups)));
      var risk = C.atRiskRows(section.groups);
      if (risk.length) nodes.push(S.table(C.atRiskHeader(result), risk));
      section.comparison.forEach(function (line) {
        nodes.push(el('p.muted.survival-comparison', line));
      });
    });
    nodes.push(el('p.muted', C.phrase('survival.figure_caption')));
    nodes.push(el('p.muted', C.phrase('survival.at_risk_caption')));
    words.method.forEach(function (line) { nodes.push(el('p.muted', line)); });
    nodes.push(el('h3', 'References'));
    nodes.push(el('ul.survival-references', words.references.map(function (ref) {
      return el('li', ref);
    })));
    return card(C.phrase('survival.heading'), nodes);
  }

  /* The area mechanic named on this borehole's record, whose service round
   * it is on (PLAN.md step 7.3). Named here, it travels in the project file;
   * a borehole with none named goes to the mechanic named for its chiefdom
   * on the rounds below. */
  function mechanicField(asset) {
    var draft = { name: asset.area_mechanic || '' };
    return el('div', [
      el('div.field-row', [
        field('Area mechanic', S.textInput(draft.name, function (v) {
          draft.name = String(v);
        }, { placeholder: 'Area mechanic', 'data-rounds': 'mechanic' }),
        asset.area_mechanic ? 'Named on this borehole’s record.'
          : 'None named on the record; the rounds look the chiefdom up.'),
      ]),
      el('div.btn-row', [button('Name the area mechanic', function () {
        var next = Object.assign({}, asset, { events: asset.events || [] });
        var name = C.trimField(draft.name);
        if (name) next.area_mechanic = name; else delete next.area_mechanic;
        saveAsset(next);
        S.toast(name ? 'Area mechanic named.' : 'Area mechanic cleared.', 'ok');
      }, { variant: 'ghost' })]),
    ]);
  }

  /* The service rounds (PLAN.md step 7.3): what is due on a day at this
   * borehole and at every borehole in the register above, grouped by area
   * mechanic and put in order, with the round sheets to print. The day is
   * the page's input, today unless another is written; the engine never
   * reads the clock. */
  function roundsCard(asset) {
    var today = new Date().toISOString().slice(0, 10);
    var when = store.get('rounds.date', '') || today;
    var text = store.get('rounds.mechanics', '');
    var parsed = C.parseAreaMechanics(text);
    var box = /** @type {HTMLTextAreaElement} */ (el('textarea.input', {
      rows: 3, 'data-rounds': 'chiefdoms',
      placeholder: 'One chiefdom a line: the chiefdom, a colon and the mechanic’s name',
    }));
    box.value = text;
    box.addEventListener('change', function () {
      store.set('rounds.mechanics', box.value);
      render();
    });
    var nodes = [
      el('p.muted', 'What is due on the day below, at this borehole and at every ' +
        'borehole in the register above: the sanitary inspection, the routine ' +
        'inspection of the pump and rising main, and the water quality sample. ' +
        'Each borehole goes to the area mechanic named on its record, else to the ' +
        'one named for its chiefdom here. The Streamlit app has the same rounds ' +
        'on its Asset registry page.'),
      el('div.field-row', [
        field('Round drawn up on', S.textInput(when, function (v) {
          store.set('rounds.date', String(v).trim());
          render();
        }, { placeholder: 'YYYY-MM-DD', 'data-rounds': 'date' }), ''),
      ]),
      field('Area mechanics by chiefdom', box, ''),
    ];
    parsed.skipped.forEach(function (line) {
      nodes.push(el('div.callout.callout-warn', el('p', line)));
    });
    if (C.isoDay(when) === null) {
      nodes.push(el('div.callout.callout-warn', el('p', 'The date should be written ' +
        'YYYY-MM-DD.')));
      return card('Service rounds', nodes);
    }
    /* this borehole first, so its record, kept in step with the design,
     * is the one read where the register holds the same borehole */
    var assets = (asset ? [asset] : []).concat(registerAssets());
    /* the round sheet says what a scan of each plate begins with, which
     * follows the report address: one the registry refuses is said here
     * and no sheet is printed until it is put right (PLAN.md step 7.1) */
    var address = String(config().service.report_url || '');
    var refused = C.checkReportUrl(address);
    if (refused) nodes.push(el('div.callout.callout-bad.rounds-address', el('p', refused)));
    var result = C.serviceRounds(assets, when, C.serviceSchedule(config()), parsed.entries,
      refused ? '' : address);
    var words = C.roundsText(result);
    nodes.push(el('div.rounds-summary', words.summary.map(function (line) {
      return el('p', line);
    })));
    result.rounds.forEach(function (one) {
      var lines = C.roundText(one);
      nodes.push(el('h3.round-name', lines[0]));
      lines.slice(1).forEach(function (line) { nodes.push(el('p.muted', line)); });
      nodes.push(S.table(C.roundHeader(), C.roundRows(one)));
    });
    if (result.rounds.length) {
      nodes.push(el('p.muted', words.method));
      nodes.push(el('p.muted', words.intervals));
    }
    nodes.push(el('div.btn-row', [button('Round sheets (.docx)', async function (event) {
      await buildRoundSheet(result, event.target);
    }, { disabled: !result.n_boreholes || !!refused })]));
    return card('Service rounds', nodes);
  }

  async function buildRoundSheet(result, node) {
    var host = node ? node.closest('.card') : $('#page-host');
    var issued = null;
    try {
      await S.withBusy(host, 'Building the round sheets…', async function () {
        await need(REPORT_BUNDLES);
        var builder = await GWT.docx.roundSheet({ style: config().style, rounds: result,
          issue: issueFor('rounds', { files: derived.registryFiles || [] }) });
        var name = 'rounds_' + result.as_of + '.docx';
        var bytes = await builder.build();
        S.download(name, bytes);
        issued = recordIssue(builder.record, name, bytes);
      });
      S.toast('Document ready.' + codeWords(issued), 'ok');
    } catch (err) {
      S.toast('Could not build the document: ' + err.message, 'error');
    }
  }

  /* The WHO form for a borehole with a handpump, and the risk statement that
   * reads the latest inspection with the E. coli count of the water quality
   * sample on show (PLAN.md step 7.5). An inspection is recorded against the
   * borehole like any other visit, so it is saved with the project and
   * merges by content when two phones meet. */
  function sanitaryCard(asset) {
    var today = new Date().toISOString().slice(0, 10);
    var risk = C.sanitaryRisk(asset, today, derived.assessment || null);
    var words = C.phraseTable('sanitary.answer');
    var questions = C.formQuestions();
    var draft = { when: today, by: '', note: '',
      answers: questions.map(function () { return '-'; }) };
    var tone = risk.action === 'urgent' ? 'bad'
      : (risk.action === 'higher' ? 'warn' : 'info');
    var choices = ['-', 'Y', 'N'].map(function (k) { return { value: k, label: words[k] }; });
    return card(C.phrase('sanitary.heading'), [
      risk.action ? S.statRow([S.stat('Action priority',
        C.phraseTable('sanitary.priority_short')[risk.action])]) : null,
      el('div.callout.callout-' + tone, el('p.sanitary-statement', risk.statement)),
      risk.inspection ? el('p.muted', C.phrase('sanitary.form_caption',
        { when: risk.inspection.label })) : null,
      risk.inspection ? S.table([C.phrase('sanitary.col_number'),
        C.phrase('sanitary.col_question'), C.phrase('sanitary.col_answer')],
      C.formRows(risk.inspection.answers, risk.inspection.form)) : null,
      el('p.muted', C.phrase('sanitary.basis')),
      el('h3', 'Record a sanitary inspection'),
      el('p.muted', 'Answer each question as found at the wellhead: yes where ' +
        'the risk is present. A question left unanswered is not counted as a ' +
        'no, so an incomplete form gives a range of scores. The Streamlit app ' +
        'has the same form on its Asset registry page.'),
      el('div.field-row', [
        field('Date of the inspection', S.textInput(draft.when, function (v) {
          draft.when = String(v).trim();
        }, { placeholder: 'YYYY-MM-DD', 'data-sanitary': 'when' }), ''),
        field('Inspected by', S.textInput('', function (v) {
          draft.by = String(v).trim();
        }, { placeholder: 'Inspector' }), ''),
      ]),
    ].concat(questions.map(function (question, i) {
      return field((i + 1) + '. ' + question, S.selectInput('-', choices, function (v) {
        draft.answers[i] = v;
      }, { 'data-sanitary': 'q' + (i + 1) }), '');
    })).concat([
      field('Note', S.textInput('', function (v) { draft.note = String(v); },
        { placeholder: 'Anything else seen' }), ''),
      el('div.btn-row', [
        button('Record the inspection', function () {
          if (C.isoDay(draft.when) === null) {
            S.toast('The date should be written YYYY-MM-DD.', 'warn');
            return;
          }
          var next = Object.assign({}, asset, {
            events: C.mergeEvents(asset.asset_id, asset.events || [],
              [C.inspectionEvent(draft.when, draft.answers.join(''), draft.by,
                draft.note)]),
          });
          saveAsset(next);
          S.toast('Recorded.', 'ok');
        }),
      ]),
    ]));
  }

  function lookupResult(typed) {
    if (!typed) return null;
    var verdict = C.validateAssetId(typed);
    /* one read with the legacy check character is valid, and said */
    return el('div.callout.callout-' + (verdict.ok ? (verdict.legacy ? 'warn' : 'ok') : 'bad'),
      verdict.ok
        ? [el('p', 'That is a valid identifier: ' + verdict.assetId),
          verdict.reason ? el('p', verdict.reason) : null]
        : el('p', verdict.reason));
  }

  function registryCard() {
    var assets = registerAssets();
    var nodes = [
      el('p.muted', 'Drop in saved project files to see the whole register: ' +
        'what is working, what is not, and what is overdue a visit. A file ' +
        'only carries an asset record once its borehole has an identifier.'),
      el('div.btn-row', [
        button('Add project files', async function () {
          var list = await S.pickFile('.json,.gwt,.yaml,.yml', true);
          if (!list || !list.length) return;
          var loaded = (derived.registry || []).slice();
          /* the files, by their hashes, which a round sheet drawn from the
           * register is issued from (PLAN.md step 8.1) */
          var files = (derived.registryFiles || []).slice();
          var skipped = 0;
          for (var i = 0; i < list.length; i++) {
            try {
              var text = await S.readFile(list[i], 'text');
              var record = assetFromProjectFile(list[i].name, text);
              if (record) {
                loaded.push(record);
                files.push(projectFileEvidence(list[i].name, text));
              } else {
                skipped += 1;
              }
            } catch (e) { skipped += 1; }
          }
          derived.registry = loaded;
          derived.registryFiles = files;
          S.toast(loaded.length + ' ' + S.plural(loaded.length, 'borehole') +
            ' in the register' + (skipped ? ', ' + skipped + ' skipped' : '') + '.',
          skipped ? 'warn' : 'ok');
          render();
        }),
        assets.length ? button('Clear', function () {
          derived.registry = [];
          derived.registryFiles = [];
          render();
        }, { variant: 'ghost' }) : null,
      ].filter(Boolean)),
    ];
    if (!assets.length) {
      nodes.push(el('p.muted', 'Nothing loaded yet.'));
      return card('Many boreholes', nodes);
    }
    var stats = C.registryStats(assets, null, C.serviceSchedule(config()));
    nodes.push(S.statRow([
      S.stat('Boreholes', String(stats.n_assets)),
      S.stat('Working', String(stats.n_functional)),
      S.stat('Not working', String(stats.n_non_functional)),
      S.stat('Condition unknown', String(stats.n_unknown)),
    ]));
    if (stats.functionality_rate !== null) {
      nodes.push(el('p', el('strong', 'Functionality rate: ' +
        C.pyFixed(stats.functionality_rate, 0) + '%')));
      nodes.push(el('p.muted', 'Over the boreholes whose condition is ' +
        'actually known. A rate computed over silence is the number that ' +
        'makes these registers untrustworthy.'));
    }
    if (stats.n_unknown) {
      nodes.push(el('div.callout.callout-warn', el('p', stats.n_unknown +
        ' ' + S.plural(stats.n_unknown, 'borehole') +
        (stats.n_unknown === 1 ? ' has' : ' have') +
        ' nothing recorded against ' +
        (stats.n_unknown === 1 ? 'it' : 'them') + ' at all. That is not ' +
        'the same as nothing having happened to ' +
        (stats.n_unknown === 1 ? 'it.' : 'them.'))));
    }
    if (stats.n_overdue_inspection + stats.n_overdue_routine + stats.n_overdue_sample) {
      nodes.push(el('p', stats.n_overdue_inspection + ' overdue a sanitary ' +
        'inspection, ' + stats.n_overdue_routine + ' overdue a routine inspection, ' +
        stats.n_overdue_sample + ' overdue a water quality sample.'));
    }
    var rows = C.registryRows(assets, null, C.serviceSchedule(config()));
    nodes.push(S.table(Object.keys(rows[0]), rows.map(function (row) {
      return Object.keys(row).map(function (key) { return String(row[key]); });
    })));
    return card('Many boreholes', nodes);
  }

  function assetFromProjectFile(name, text) {
    var payload = /\.ya?ml$/i.test(name) ? S.parseYaml(text) : JSON.parse(text);
    if (!payload || typeof payload !== 'object') return null;
    /* the Streamlit file carries it under "asset"; this app's own under
     * state.asset, because that is where its store keeps it */
    var raw = payload.asset ||
      (payload.state && typeof payload.state === 'object' ? payload.state.asset : null);
    return C.assetFromDict(raw || {});
  }

  /* --- reports from the plate and by SMS (PLAN.md step 7.1) ----------------
   * A plate printed with the report address set carries a link to
   * #/report/<identifier> here. A report made on that page waits in this
   * browser's queue (reports.queue, kept in IndexedDB with the rest of the
   * session and carried across projects, as the calibration in force is)
   * until the Asset registry page is opened on the borehole it names, when
   * it is merged into that borehole's history by the registry's own rule. A
   * mechanic can carry the queue to whoever holds that borehole's project as
   * a small file. SMS messages and such a file are imported on the Asset
   * registry page; a report by SMS that the registry reads only with a note
   * waits in reports.held until a person confirms it.
   * ---------------------------------------------------------------------- */

  /* what the report page holds while it is being filled in */
  var reportDraft = null;

  /* the list kept under path, its entries that are records: a session from a
   * hand-edited or damaged store reads as an empty queue, not as a page
   * that cannot be drawn */
  function reportList(path) {
    var list = store.get(path);
    return Array.isArray(list) ? list.filter(function (r) {
      return r !== null && typeof r === 'object' && !Array.isArray(r);
    }) : [];
  }
  function reportQueue() { return reportList('reports.queue'); }
  function heldReports() { return reportList('reports.held'); }

  /* An identifier to show the shape of one, its check character worked out
   * rather than typed, so it stays right if the calculation is corrected. */
  function exampleAssetId() {
    return 'SL-WAR-8FEEVKQ-' + C.checkCharacter('SL-WAR-8FEEVKQ');
  }

  /* One queued report is told from another by its borehole and the
   * identifier the registry gives its record, so the same report queued
   * twice is kept once, the copy with a photograph if one has it. */
  function reportKey(r) {
    return r.asset_id + '|' + C.eventId(r.asset_id, r.when, r.kind, r.note, r.by);
  }

  function keepReports(path, records) {
    var list = reportList(path);
    /** @type {Object<string, number>} */
    var at = {};
    list.forEach(function (r, i) { at[reportKey(r)] = i; });
    var added = 0;
    records.forEach(function (r) {
      var key = reportKey(r);
      if (!Object.prototype.hasOwnProperty.call(at, key)) {
        at[key] = list.length;
        list.push(r);
        added += 1;
      } else if (!list[at[key]].photo && r.photo) {
        list[at[key]] = r;
      }
    });
    store.set(path, list);
    return added;
  }

  /* The registry page opened on a borehole: the reports waiting for it are
   * merged into its history and leave the queue; the rest stay. */
  function mergeQueuedReports(asset) {
    if (!asset) return asset;
    var queue = reportQueue();
    var mine = queue.filter(function (r) { return r.asset_id === asset.asset_id; });
    if (!mine.length) return asset;
    var merged = C.mergeReports([asset], mine);
    var record = merged.assets[0];
    store.set('asset', record);
    store.set('reports.queue', queue.filter(function (r) { return r.asset_id !== asset.asset_id; }));
    /* a report already in the history leaves the queue and adds nothing */
    if (merged.added) derived.reportsMerged = { asset_id: asset.asset_id, added: merged.added };
    return C.assetWithRisingMain(record, derived.design ? derived.design.rising_main : null);
  }

  /* The register of Many boreholes, with the reports waiting on this phone
   * shown in the histories of the boreholes they name. The project files
   * are not changed: a report reaches a borehole's own record when its
   * project is opened here. */
  function registerAssets() {
    var register = derived.registry || [];
    var queue = reportQueue();
    return queue.length && register.length ? C.mergeReports(register, queue).assets : register;
  }

  function reportTable(records) {
    return S.table(['Borehole', 'Day', 'Says', 'Note', 'By', 'Photograph'],
      records.map(function (r) {
        return [r.asset_id, r.when, C.phraseTable('fault_reports.choices')[r.choice] || '',
          r.note || '', r.by || '', r.photo ? 'yes' : ''];
      }));
  }

  function exportReports() {
    var queue = reportQueue();
    S.download('borehole-reports.json', JSON.stringify(C.reportsFile(queue), null, 1),
      'application/json');
    S.toast(queue.length + ' ' + S.plural(queue.length, 'report') + ' written to ' +
      'borehole-reports.json. They stay on this phone until their boreholes’ records ' +
      'are opened here, or until they are cleared.', 'ok');
  }

  /* The queue emptied by a person, once the file has gone to whoever holds
   * the boreholes' records: asked first, since nothing else keeps them. */
  function clearReports() {
    var n = reportQueue().length;
    var asked = S.modal('Clear the reports waiting?', el('p', n + ' ' + S.plural(n, 'report') +
      ' on this phone will be deleted. Nothing else keeps ' + (n === 1 ? 'it' : 'them') +
      ' until ' + (n === 1 ? 'it reaches its borehole’s' : 'they reach their boreholes’') +
      ' records, so export the file first and see it arrive.'), [
      button('Clear', function () {
        store.set('reports.queue', []);
        /* closed through its own close(), which hands the keyboard back to
         * the page, before the toast a dialog still open could keep from
         * being heard */
        asked.close();
        S.toast('The reports waiting on this phone were cleared.', 'ok');
        render();
      }, { variant: 'danger' }),
    ]);
  }

  PAGES.report = function () {
    var typed = route.item || '';
    var verdict = typed ? C.validateAssetId(typed) : null;
    var nodes = [
      pageHead('Report on a borehole', 'Say whether a borehole is working, broken, ' +
        'slow, or giving water that tastes or looks wrong. The report waits on this ' +
        'phone, with no network needed, until the borehole’s record is opened on the ' +
        'Asset registry page here, or the reports are carried as a file to whoever ' +
        'holds it.'),
      el('p.muted.reports-browser-only', C.phrase('fault_reports.browser_only')),
    ];
    var open = currentAsset();
    /* The card is the item the address names, whatever was typed into it:
     * this page needs no project, so an identifier the project open here
     * does not hold is not "nothing here" (showItem) but a report to make,
     * or a mistyped identifier, which lookupResult says. */
    nodes.push(itemNode(typed, card('The borehole', [
      field('Identifier on the plate', S.textInput(typed, function (v) {
        goto('report', String(v).trim());
      }, { placeholder: exampleAssetId(), 'data-report': 'identifier' }),
      'Quote it in full, the last character included: it is a check character, and ' +
      'it is what stops a report being recorded against another village’s borehole.'),
      lookupResult(typed),
      verdict && verdict.ok && open && open.asset_id === verdict.assetId
        ? el('p.muted', 'This is the borehole of the project open here: ' +
          C.assetLabel(open) + ', on record as ' +
          C.assetState(open, null, C.serviceSchedule(config())).label.toLowerCase() + '.')
        : null,
    ])));
    if (verdict && verdict.ok) nodes.push(reportForm(String(verdict.assetId)));
    var queue = reportQueue();
    nodes.push(card('Reports waiting on this phone', queue.length ? [
      reportTable(queue),
      el('div.btn-row', [
        button('Export the reports (.json)', exportReports),
        button('Open the Asset registry', function () { goto('registry'); },
          { variant: 'ghost' }),
        button('Clear the reports waiting', clearReports, { variant: 'ghost' }),
      ]),
      el('p.muted', 'A report is merged into its borehole’s history when the Asset ' +
        'registry page is opened here on that borehole’s project. For a borehole whose ' +
        'project is elsewhere, export the reports and import the file on the Asset ' +
        'registry page of either app where it is kept.'),
    ] : [el('p.muted', 'None.')]));
    return nodes;
  };

  function reportForm(assetId) {
    if (!reportDraft || reportDraft.asset_id !== assetId) {
      reportDraft = { asset_id: assetId, choice: '', when: new Date().toISOString().slice(0, 10),
        by: '', note: '', photo: null };
    }
    var draft = reportDraft;
    var choices = C.phraseTable('fault_reports.choices');
    return card('What is the matter', [
      el('div.btn-row.report-choices', C.REPORT_CHOICES.map(function (choice) {
        return el('button.btn' + (draft.choice === choice ? '' : '.btn-ghost'), {
          type: 'button', 'data-choice': choice,
          'aria-pressed': draft.choice === choice ? 'true' : 'false',
          onclick: function () { draft.choice = choice; render(); },
        }, choices[choice]);
      })),
      el('div.field-row', [
        field('Day', S.textInput(draft.when, function (v) { draft.when = String(v).trim(); },
          { placeholder: 'YYYY-MM-DD', 'data-report': 'when' }), ''),
        field('Your name', S.textInput(draft.by, function (v) { draft.by = String(v); },
          { placeholder: 'Optional', 'data-report': 'by' }), ''),
      ]),
      field('Note', S.textInput(draft.note, function (v) { draft.note = String(v); },
        { placeholder: 'Optional: what was seen', 'data-report': 'note' }), ''),
      GWT.imageSlot.create({
        key: 'report', label: 'Photograph (optional)', value: draft.photo,
        askPosition: askPhotoPosition,
        onChange: function (v) { draft.photo = v; },
      }),
      photoPositionToggle(),
      el('div.btn-row', [button('Save the report', function () {
        var photo = draft.photo || {};
        var record = C.reportRecord(assetId, draft.choice, draft.when, draft.note, draft.by,
          photo.dataUrl || '', photo.provenance || null);
        if (record.status !== 'accepted') {
          S.toast(record.reason, 'warn', 8000);
          return;
        }
        keepReports('reports.queue', [record]);
        reportDraft = null;
        S.toast('Saved on this phone. ' + reportQueue().length + ' ' +
          S.plural(reportQueue().length, 'report') + ' waiting.', 'ok');
        render();
      })]),
    ]);
  }

  /* The registry page's card for reports: what waits on this phone, the
   * import of SMS messages and of a phone's file of reports, what the last
   * import made of each line, and the reports held for a person to confirm. */
  function reportsCard(asset) {
    var queue = reportQueue(), held = heldReports();
    var elsewhere = queue.filter(function (r) { return !asset || r.asset_id !== asset.asset_id; });
    var registered = {};
    (derived.registry || []).forEach(function (a) { registered[a.asset_id] = true; });
    var shown = elsewhere.filter(function (r) {
      return Object.prototype.hasOwnProperty.call(registered, r.asset_id);
    }).length;
    var nodes = [
      el('p.muted', C.phrase('fault_reports.browser_only')),
      el('p.muted', C.smsFormat()),
      el('div.field-row', [
        field('Day received', S.textInput(
          store.get('reports.receivedOn', ''), function (v) {
            store.set('reports.receivedOn', String(v).trim());
          }, { placeholder: 'YYYY-MM-DD', 'data-report': 'received-on' }),
        C.phrase('fault_reports.received_on_help')),
      ]),
      el('div.btn-row', [
        button('Import SMS messages or a file of reports', importReports),
        queue.length ? button('Export the reports waiting (.json)', exportReports,
          { variant: 'ghost' }) : null,
        queue.length ? button('Clear the reports waiting', clearReports,
          { variant: 'ghost' }) : null,
        button('Report on a borehole', function () {
          goto('report', asset ? asset.asset_id : '');
        }, { variant: 'ghost' }),
      ].filter(Boolean)),
    ];
    if (elsewhere.length) {
      nodes.push(el('p.reports-waiting', elsewhere.length + ' ' +
        S.plural(elsewhere.length, 'report') + ' on this phone ' +
        (elsewhere.length === 1 ? 'names a borehole' : 'name boreholes') +
        ' whose project is not open here' +
        (shown ? '; ' + shown + ' of them ' + (shown === 1 ? 'is' : 'are') +
          ' shown in Many boreholes below, whose files are not changed' : '') +
        '. They wait until the project is opened here, or the file is exported.'));
    }
    var last = derived.reportImport;
    if (last && last.length) {
      nodes.push(el('p.reports-summary', C.importSummary(last)));
      nodes.push(S.table(C.reportHeader(), C.reportRows(last)));
    }
    if (held.length) {
      nodes.push(el('h3', C.phraseTable('fault_reports.outcome').held));
      held.forEach(function (r, i) {
        nodes.push(el('div.callout.callout-warn.report-held', [
          el('p', [el('strong', r.asset_id + ', ' + r.when + ': '),
            C.phraseTable('fault_reports.choices')[r.choice] + (r.note ? ' (' + r.note + ')' : '') +
            ', ' + r.by + '.']),
          el('p', r.reason),
          el('div.btn-row', [
            button(C.phrase('fault_reports.confirm'), function () {
              keepReports('reports.queue', [C.confirmReport(r)]);
              store.set('reports.held', heldReports().filter(function (x, j) { return j !== i; }));
              render();
            }),
            button('Discard', function () {
              store.set('reports.held', heldReports().filter(function (x, j) { return j !== i; }));
              render();
            }, { variant: 'ghost' }),
          ]),
        ]));
      });
    }
    return card(C.phrase('fault_reports.heading'), nodes);
  }

  /* SMS messages (any text file, one a line) or a file of reports (.json):
   * each read, what it accepted queued, what it held kept for a person,
   * and the lot shown, refusals and their reasons included. */
  async function importReports() {
    var list = await S.pickFile('.txt,.csv,.json,text/plain,application/json', true);
    if (!list || !list.length) return;
    var records = [];
    for (var i = 0; i < list.length; i++) {
      var text = String(await S.readFile(list[i], 'text'));
      if (/\.json$/i.test(list[i].name)) {
        try {
          records = records.concat(C.readReportsFile(JSON.parse(text)));
        } catch (e) {
          S.toast(list[i].name + ': ' + C.phrase('fault_reports.file_refused'), 'error', 8000);
        }
      } else {
        records = records.concat(C.readSmsLines(text, store.get('reports.receivedOn', '')));
      }
    }
    keepReports('reports.queue', records.filter(function (r) { return r.status === 'accepted'; }));
    keepReports('reports.held', records.filter(function (r) { return r.status === 'held'; }));
    derived.reportImport = records;
    S.toast(C.importSummary(records), 'ok', 8000);
    render();
  }

  async function buildAssetDoc(kind, asset, node) {
    var host = node ? node.closest('.card') : $('#page-host');
    var issued = null;
    charts.usePrintPalette(true);
    try {
      await S.withBusy(host, 'Building the document…', async function () {
        await need(REPORT_BUNDLES);
        var cfg = config();
        var context = {
          style: cfg.style, asset: asset,
          state: C.assetState(asset, null, C.serviceSchedule(cfg)),
          /* a plate on the headworks makes no claim about the water, so it is
           * not held back for want of a laboratory panel */
          readiness: reportReadiness(kind === 'placard' ? 'placard' : 'asset'),
          /* only the plate carries the symbol, so only the plate is held to
           * the report address it links to (PLAN.md step 7.1) */
          symbol: kind === 'placard'
            ? qrDataUrl(C.qrPayload(asset, cfg.service.report_url), { ecc: 'H', scale: 8 })
            : null,
          reportUrl: cfg.service.report_url,
        };
        if (kind !== 'placard') {
          /* the record is what a district water office reads before sending a
           * repair team, so it says where to send it */
          context.areaNote = await areaNoteFor(asset);
          context.areaMaps = await areaFiguresFor(asset);
          /* the sample whose E. coli count the sanitary risk reads */
          context.assessment = derived.assessment || null;
        }
        context.issue = issueFor(kind === 'placard' ? 'placard' : 'asset');
        var builder = kind === 'placard'
          ? await GWT.docx.assetPlacard(context)
          : await GWT.docx.assetRecordReport(context);
        var bytes = await builder.build();
        var name = (kind === 'placard' ? 'placard_' : 'asset_') + asset.asset_id + '.docx';
        S.download(name, bytes);
        issued = recordIssue(builder.record, name, bytes);
      });
      S.toast('Document ready.' + codeWords(issued), 'ok');
    } catch (err) {
      S.toast('Could not build the document: ' + err.message, 'error');
    } finally {
      charts.usePrintPalette(false);
    }
  }

  PAGES.portfolio = function () {
    var summaries = derived.portfolio || [];
    var chosenIndex = Math.min(store.get('portfolio.site', 0), Math.max(summaries.length - 1, 0));

    var nodes = [
      pageHead('Portfolio', 'Many boreholes side by side. Save a project from ' +
        'any page — each file carries a short summary — then drop several of ' +
        'them here for a status map, a comparison table and the headline ' +
        'figures a water manager needs.'),
      card('Saved projects', [
        el('p.muted', 'Project files from this app (.gwt.json) and from the ' +
          'Streamlit app (.yaml) both work, so a programme run across the two ' +
          'still pools into one view.'),
        el('div.btn-row', [
          button('Add project files', async function () {
            var list = await S.pickFile('.json,.gwt,.yaml,.yml', true);
            if (!list || !list.length) return;
            var loaded = derived.portfolio ? derived.portfolio.slice() : [];
            var ledgers = portfolioLedgers().slice();
            var works = portfolioWorks().slice();
            /* the files, by their hashes, which a calibration report over the
             * pooled ledgers is issued from (PLAN.md step 8.1) */
            var files = (derived.portfolioFiles || []).slice();
            var skipped = 0;
            for (var i = 0; i < list.length; i++) {
              try {
                var text = await S.readFile(list[i], 'text');
                var entry = projectFileEntry(list[i].name, text);
                loaded.push(entry.summary);
                ledgers.push(entry.ledger);
                works.push(entry.works);
                files.push(projectFileEvidence(list[i].name, text));
              } catch (e) { skipped += 1; }
            }
            derived.portfolio = loaded;
            derived.portfolioLedgers = ledgers;
            derived.portfolioWorks = works;
            derived.portfolioFiles = files;
            S.toast(loaded.length + ' ' + S.plural(loaded.length, 'project') +
              ' loaded' + (skipped ? ', ' + skipped + ' skipped' : '') + '.',
            skipped ? 'warn' : 'ok');
            render();
          }),
          summaries.length ? button('Add this project', function () {
            derived.portfolioLedgers = portfolioLedgers().concat([currentLedger()]);
            derived.portfolioWorks = portfolioWorks().concat([currentWorks()]);
            derived.portfolio = (derived.portfolio || []).concat([projectSummary()]);
            render();
          }, { variant: 'ghost' }) : null,
          summaries.length ? button('Clear', function () {
            derived.portfolio = null; derived.portfolioLedgers = null; derived.portfolioWorks = null;
            derived.portfolioFiles = null;
            render();
          }, { variant: 'ghost' }) : null,
        ]),
        !summaries.length ? el('p.muted', 'Nothing loaded yet. You can also ' +
          'start with the project open in this window:') : null,
        !summaries.length ? button('Start from the open project', function () {
          derived.portfolio = [projectSummary()];
          derived.portfolioLedgers = [currentLedger()];
          derived.portfolioWorks = [currentWorks()];
          render();
        }, { variant: 'ghost' }) : null,
      ]),
    ];

    if (!summaries.length) {
      nodes.push(S.empty('Load two or more saved project files to build the ' +
        'portfolio: a status map, a comparison table and the programme figures.'));
      nodes.push(calibrationSetsCard([]));
      return nodes;
    }

    var stats = C.portfolioStats(summaries);
    nodes.push(card('Programme', [
      S.statRow([
        S.stat('Projects', String(stats.n_projects)),
        S.stat('Successful', String(stats.n_successful),
          'of ' + stats.n_drilled + ' drilled'),
        S.stat('Success rate', stats.success_rate !== null
          ? stats.success_rate.toFixed(0) + '%' : '—', 'over drilled holes'),
        S.stat('Mean safe yield', stats.mean_safe_yield_m3_per_h !== null
          ? stats.mean_safe_yield_m3_per_h.toFixed(2) + ' m³/h' : '—'),
        S.stat('Mean cost/m', stats.mean_cost_per_meter_usd !== null
          ? S.money(stats.mean_cost_per_meter_usd, 0) : '—'),
      ]),
      /* Three rates, not one. A single "safe to drink" tile counted an
       * aesthetic exceedance as safe and hid national-standard failures
       * inside it, so a breached programme showed 100%. */
      S.statRow([
        S.stat('Water compliant', stats.wq_compliant_rate !== null
          ? stats.wq_compliant_rate.toFixed(0) + '%' : '—',
          'of ' + stats.n_wq_assessed + ' sampled: meets every health and ' +
          'national limit'),
        S.stat('Water failing', stats.wq_fail_rate !== null
          ? stats.wq_fail_rate.toFixed(0) + '%' : '—',
          'exceeds a health guideline or a national limit'),
        S.stat('Water unproven', stats.wq_unproven_rate !== null
          ? stats.wq_unproven_rate.toFixed(0) + '%' : '—',
          'results incomplete or not evaluable'),
      ]),
      stats.n_status_unrecognised
        ? el('div.callout.callout-warn', el('p', stats.n_status_unrecognised +
          ' ' + S.plural(stats.n_status_unrecognised, 'project') +
          (stats.n_status_unrecognised === 1 ? ' carries' : ' carry') +
          ' a status this toolkit does not recognise; ' +
          (stats.n_status_unrecognised === 1 ? 'it is' : 'they are') +
          ' counted as neither successful nor dry. Correct the status on ' +
          'the drilling log.'))
        : null,
    ].filter(Boolean)));

    var points = C.portfolioPoints(summaries);
    nodes.push(card('Where they are', [
      points.length ? charts.figure(charts.siteMap({
        title: 'Borehole portfolio', named: true,
        points: points.map(function (p) {
          return { lon: p.lon, lat: p.lat, label: p.label, shape: 'o', size: 7.5,
            colour: C.STATUS_COLORS[p.status] };
        }),
        key: Object.keys(C.STATUS_LABELS).filter(function (key) {
          return points.some(function (p) { return p.status === key; });
        }).map(function (key) {
          return { label: C.STATUS_LABELS[key], kind: 'point', size: 7, colour: C.STATUS_COLORS[key] };
        }),
      }), 'Project status by location', { filename: 'portfolio_map' })
        : S.empty('Add GPS coordinates to the projects to place them on the map.'),
    ]));

    nodes.push(card('Comparison', [
      S.table([
        { key: 'Community', label: 'Community', phone: { span: 12, bare: true } },
        { key: 'District', label: 'District', phone: { span: 6 } },
        { key: 'Status', label: 'Status', phone: { span: 6 } },
        { key: 'Depth (m)', label: 'Depth (m)', align: 'right', phone: { order: 1 } },
        { key: 'Safe yield (m3/h)', label: 'Safe yield (m³/h)', align: 'right',
          phone: { order: 1 } },
        { key: 'Water', label: 'Water', phone: { span: 12, order: 2 } },
        { key: 'Cost/m (USD)', label: 'Cost/m (USD)', align: 'right', phone: { order: 1 } },
      ], C.portfolioRows(summaries), {
        stack: true,
        rowClass: function (row, i) {
          return C.classifyStatus(summaries[i]) === 'dry' ? 'row-bad' : '';
        },
      }),
    ]));

    var chosen = summaries[chosenIndex];
    nodes.push(card('Site detail', [
      el('p.muted', 'Drill into one site for its full record and a one-page brief.'),
      field('Site', S.selectInput(String(chosenIndex),
        summaries.map(function (s, i) {
          return { value: String(i), label: C.portfolioSiteLabel(s, i) };
        }), function (value) {
          store.set('portfolio.site', Number(value)); render();
        })),
      S.table([
        { key: '0', label: 'Field' },
        { key: '1', label: 'Value' },
      ], C.portfolioSiteDetail(chosen)),
      el('div.btn-row', [
        button('Download site brief (.txt)', function () {
          var name = String(chosen.community || 'site').trim().replace(/\s+/g, '_');
          S.download(name + '_brief.txt', C.portfolioOnePager(chosen), 'text/plain');
        }),
      ]),
    ]));

    nodes.push(scorecardsCard(summaries));

    /* the files' ledgers of predictions and outcomes, pooled (PLAN.md step
     * 5.1): each point once, the drilled ones beside what was found */
    var ledgers = portfolioLedgers();
    var pooled = C.poolLedgers(summaries.map(function (s, i) {
      return [C.portfolioSiteLabel(s), ledgers[i] || null];
    }));
    var table = C.ledgerRows(pooled);
    nodes.push(card('Predictions and outcomes', [
      el('p.muted', C.ledgerSummary(pooled)),
      table.rows.length ? S.table(table.header, table.rows) : null,
      pooled.length ? el('div.btn-row', [
        /* every entry with its numbers, for the calibration that learns
         * from them (PLAN.md step 5.2); the Python app writes the same file */
        button('Download the pooled ledger (.json)', function () {
          S.download('pooled_ledger.json', JSON.stringify(pooled, null, 1), 'application/json');
        }),
      ]) : null,
    ].filter(Boolean)));
    if (pooled.length) nodes.push(calibrationCard(pooled));
    nodes.push(calibrationSetsCard(pooled));
    return nodes;
  };

  /* The calibration set in force in this browser (PLAN.md step 5.3): its
   * name and what it changes, to download, to replace with a file or to
   * return to the provisional default; with pooled ledgers, a set fitted to
   * them and reviewed beside it; and sets other organisations adopted,
   * pooled into one and reviewed the same way (PLAN.md step 5.5). Either is
   * for a named person to adopt and put in force. Nothing changes until
   * someone does. */
  function calibrationSetsCard(pooled) {
    var cfg = config();
    var held = C.inForce(cfg);
    var changes = C.setChanges(held);
    /** @type {Array<Node|null>} */
    var body = [
      el('p.muted', C.phrase('calibration_sets.page_lead')),
      el('p', C.phrase('calibration_sets.page_in_force', { name: C.setName(held) })),
      changes.length ? el('ul', changes.map(function (line) { return el('li', line); })) : null,
      el('div.btn-row', [
        button(C.phrase('calibration_sets.page_download'), function () {
          S.download('calibration.yaml', C.setYaml(held), 'application/x-yaml');
        }),
        held.version !== 0 ? button(C.phrase('calibration_sets.page_default'), function () {
          putSetInForce(C.defaultSet());
        }, { variant: 'ghost' }) : null,
      ]),
      el('p.muted', C.phrase('calibration_sets.page_share')),
      field(C.phrase('calibration_sets.page_load'), button(C.phrase('calibration_sets.page_load_button'),
        loadSetFile, { variant: 'ghost' })),
    ];
    if (!pooled.length) {
      body.push(el('p.muted', C.phrase('calibration_sets.page_fit_none')));
    } else {
      /* a fit is reviewed while the files it was fitted to and the set it
       * was fitted under are the ones on the page */
      var basis = JSON.stringify([pooled, held]);
      body.push(el('div.btn-row', [
        button(C.phrase('calibration_sets.page_fit'), function () {
          derived.calibrationCandidate = { set: C.fitSet(pooled, localDate(), cfg), basis: basis };
          render();
        }, { title: C.phrase('calibration_sets.page_fit_help') }),
      ]));
      var fitted = derived.calibrationCandidate;
      if (fitted && fitted.basis === basis) {
        body.push(setReviewNode(fitted.set, held, cfg, function () { derived.calibrationCandidate = null; }));
      }
    }
    /* sets from other organisations, pooled, reviewed while the set in
     * force they were pooled beside is the one in force */
    body.push(el('h3', C.phrase('calibration_sets.page_pool')));
    body.push(el('p.muted', C.phrase('calibration_sets.page_pool_help')));
    body.push(field(C.phrase('calibration_sets.page_pool_load'),
      button(C.phrase('calibration_sets.page_pool_button'), function () { poolSetFiles(cfg); },
        { variant: 'ghost' })));
    var pooledSet = derived.calibrationPooled;
    if (pooledSet && pooledSet.basis === JSON.stringify(held)) {
      body.push(setReviewNode(pooledSet.set, held, cfg, function () { derived.calibrationPooled = null; }));
    }
    return card(C.phrase('calibration_sets.page_heading'), body.filter(Boolean));
  }

  /* calibration.yaml files other organisations adopted, pooled into one set
   * for review (PLAN.md step 5.5); a file that is not a set, or a set that
   * cannot be pooled, is refused in a sentence naming its file. */
  async function poolSetFiles(cfg) {
    var list = await S.pickFile('.yaml,.yml', true);
    if (!list || !list.length) return;
    var raws = [], labels = [];
    for (var i = 0; i < list.length; i++) {
      labels.push(list[i].name);
      try {
        raws.push(S.parseYaml(await S.readFile(list[i], 'text')));
      } catch (e) {
        raws.push(null);
      }
    }
    derived.calibrationPooled = null;
    try {
      derived.calibrationPooled = { set: C.poolSets(raws, localDate(), cfg, labels),
        basis: JSON.stringify(C.inForce(cfg)) };
    } catch (e) {
      S.toast(/** @type {Error} */ (e).message, 'error');
    }
    render();
  }

  /* A fitted or pooled set's review beside the set in force, and where it
   * fits anything, the name of whoever adopts it, their organisation (the
   * one the reports are branded with, to start) and a contact, and the
   * button that adopts it; done() drops the review once it is adopted. */
  function setReviewNode(candidate, held, cfg, done) {
    var review = C.setReview(candidate, cfg);
    var adopter = S.textInput('', function () {},
      { 'aria-label': C.phrase('calibration_sets.page_adopter') });
    var organisation = S.textInput(cfg.style.organisation || '', function () {},
      { 'aria-label': C.phrase('calibration_sets.page_organisation') });
    var contact = S.textInput('', function () {},
      { 'aria-label': C.phrase('calibration_sets.page_contact') });
    return el('div.calibration-review', [
      el('h3', review.title),
      review.summary.map(function (text) { return el('p', text); }),
      review.tables.map(function (table) {
        return [el('p.muted', table.caption), S.table(table.header, table.rows)];
      }).flat(),
      review.adoptable ? field(C.phrase('calibration_sets.page_adopter'), adopter,
        C.phrase('calibration_sets.page_adopter_help')) : null,
      review.adoptable ? field(C.phrase('calibration_sets.page_organisation'), organisation,
        C.phrase('calibration_sets.page_organisation_help')) : null,
      review.adoptable ? field(C.phrase('calibration_sets.page_contact'), contact,
        C.phrase('calibration_sets.page_contact_help')) : null,
      review.adoptable ? el('div.btn-row', [
        button(C.phrase('calibration_sets.page_adopt'), function () {
          var adopted;
          try {
            adopted = C.adoptSet(candidate, /** @type {HTMLInputElement} */ (adopter).value,
              localDate(), held, /** @type {HTMLInputElement} */ (organisation).value,
              /** @type {HTMLInputElement} */ (contact).value);
          } catch (e) {
            S.toast(e.message, 'error');
            return;
          }
          if (putSetInForce(adopted)) done();
        }),
      ]) : null,
    ].flat().filter(Boolean));
  }

  /* Put the set s in force in this browser, or say why not; true where it
   * is. Every page reads by it from here, and the survey already inverted is
   * read by it again. */
  function putSetInForce(s) {
    var checked;
    try {
      checked = C.checkInForce(s);
    } catch (e) {
      S.toast(e.message, 'error');
      return false;
    }
    store.set('calibration', checked.version === 0 ? null : checked);
    S.toast(C.phrase('calibration_sets.page_put_in_force', { name: C.setName(checked) }), 'ok');
    recompute().then(render);
    render();
    return true;
  }

  /* A calibration.yaml, read whole or refused, put in force. */
  async function loadSetFile() {
    var file = await S.pickFile('.yaml,.yml');
    if (!file) return;
    var raw;
    try {
      raw = S.parseYaml(await S.readFile(file, 'text'));
    } catch (e) {
      S.toast(C.phrase('calibration_sets.unreadable',
        { why: C.phrase('calibration_sets.why_not_mapping') }), 'error');
      return;
    }
    putSetInForce(raw);
  }

  /* The calibration report over the pooled ledgers (PLAN.md step 5.2): its
   * summary and two figures on the page, and the whole report, with the
   * band, the odds and the hit rates, as a Word document. */
  function calibrationCard(pooled) {
    var cfg = config();
    var content = C.calibrationContent(pooled, localDate(), cfg);
    var figures = calibrationFigureList(pooled, content, cfg);
    return card('Calibration', [
      content.summary.slice(1).map(function (text) { return el('p', text); }),
      figures.map(function (fig) {
        return charts.figure(fig.draw(), fig.caption, { filename: 'calibration_' + fig.key });
      }),
      el('div.btn-row', [
        button('Build the calibration report (.docx)', function (event) {
          buildCalibration(pooled, event.target);
        }),
      ]),
    ].flat());
  }

  /* the figures the report's content names, each with what draws it */
  function calibrationFigureList(pooled, content, cfg) {
    var draws = {
      depth: function () { return charts.depthCalibration(C.depthScores(pooled, cfg)); },
      reliability: function () { return charts.reliabilityDiagram(C.oddsScores(pooled, cfg)); },
    };
    var out = [];
    content.sections.forEach(function (section) {
      section.figures.forEach(function (fig) {
        out.push({ key: fig.key, caption: fig.caption, draw: draws[fig.key] });
      });
    });
    return out;
  }

  async function buildCalibration(pooled, node) {
    var host = node ? node.closest('.card') : $('#page-host');
    try {
      await need(REPORT_BUNDLES);
    } catch (e) {
      S.toast('Could not build the calibration report: ' + e.message, 'error');
      return;
    }
    charts.usePrintPalette(true);
    try {
      await S.withBusy(host, 'Building the calibration report…', async function () {
        var cfg = config();
        var issue = issueFor('calibration', { files: derived.portfolioFiles || [] });
        var content = C.calibrationContent(pooled, issue.issued_on, cfg);
        var figures = {};
        var list = calibrationFigureList(pooled, content, cfg);
        /* one at a time, so that no more than one figure's canvas is held */
        for (var i = 0; i < list.length; i++) figures[list[i].key] = await charts.toPng(list[i].draw());
        var builder = GWT.docx.calibrationReport({ style: cfg.style, content: content, figures: figures,
          issue: issue });
        /* saved first: the builder has no record until it has built the document */
        var calibrationBytes = await builder.save('Calibration_Report.docx');
        recordIssue(builder.record, 'Calibration_Report.docx', calibrationBytes);
        S.toast(savedWords('Calibration_Report.docx', builder.record), 'ok');
      });
    } catch (e) {
      S.toast('Could not build the calibration report: ' + e.message, 'error');
      console.error(e);
    } finally {
      charts.usePrintPalette(false);
    }
  }

  /* The ledgers of the project files on the Portfolio page, by the index of
   * their summaries; a summary added before ledgers were kept has none. */
  function portfolioLedgers() {
    var summaries = derived.portfolio || [];
    var ledgers = derived.portfolioLedgers || [];
    return summaries.map(function (_, i) { return ledgers[i] || null; });
  }

  /* likewise their works records (PLAN.md step 6.3), null for a file with none */
  function portfolioWorks() {
    var summaries = derived.portfolio || [];
    var works = derived.portfolioWorks || [];
    return summaries.map(function (_, i) { return works[i] || null; });
  }

  /* each project file on the Portfolio page as the contractor scorecards
   * read it: [label, works record, ledger] */
  function scorecardFiles(summaries) {
    var ledgers = portfolioLedgers(), works = portfolioWorks();
    return summaries.map(function (s, i) { return [C.portfolioSiteLabel(s), works[i], ledgers[i]]; });
  }

  /* The contractor scorecards over the files (PLAN.md step 6.3): the
   * summary, the scorecards and the checks that failed on the page, and the
   * whole report as a Word document. The Streamlit app shows the same. */
  function scorecardsCard(summaries) {
    var cfg = config();
    var files = scorecardFiles(summaries);
    var content = C.scorecardContent(files, localDate(), cfg);
    /** @type {Array<Node|null>} */
    var body = [el('p.muted', C.phrase('scorecards.page_lead'))];
    content.summary.forEach(function (text) { body.push(el('p', text)); });
    content.sections.forEach(function (section) {
      if (section.key !== 'cards' && section.key !== 'checks') return;
      section.tables.forEach(function (table) {
        body.push(el('p.muted', table.caption));
        body.push(S.table(table.header, table.rows, { stack: true,
          phone: table.header.map(function (_, i) {
            return i ? { span: 6 } : { span: 12, bare: true };
          }) }));
      });
    });
    body.push(el('div.btn-row', [
      button(C.phrase('scorecards.page_build'), function (event) {
        buildScorecards(files, event.target);
      }, { title: C.phrase('scorecards.page_build_help') }),
    ]));
    return card(C.phrase('scorecards.page_heading'), body.filter(Boolean));
  }

  async function buildScorecards(files, node) {
    var host = node ? node.closest('.card') : $('#page-host');
    try {
      await need(REPORT_BUNDLES);
    } catch (e) {
      S.toast('Could not build the contractor scorecards: ' + e.message, 'error');
      return;
    }
    try {
      await S.withBusy(host, 'Building the contractor scorecards…', async function () {
        var cfg = config();
        /* issued from the project files on the page (PLAN.md step 8.1) */
        var issue = issueFor('scorecards', { files: derived.portfolioFiles || [] });
        var builder = GWT.docx.scorecardReport({ style: cfg.style,
          content: C.scorecardContent(files, issue.issued_on, cfg), issue: issue });
        /* saved first: the builder has no record until it has built the document */
        var scorecardBytes = await builder.save('Contractor_Scorecards.docx');
        recordIssue(builder.record, 'Contractor_Scorecards.docx', scorecardBytes);
        S.toast(savedWords('Contractor_Scorecards.docx', builder.record), 'ok');
      });
    } catch (e) {
      S.toast('Could not build the contractor scorecards: ' + e.message, 'error');
      console.error(e);
    }
  }

  /* --- settings ------------------------------------------------------------- */

  PAGES.settings = function () {
    var cfg = config();
    function bindCfg(section, key) {
      return function (value) {
        store.set('config.' + section + '.' + key, value);
        /* a changed setting is a different key: the recompute inverts
         * again what the setting could change, and nothing else */
        inversionsStopped = false;
        recompute().then(refresh);
      };
    }
    function numberFields(section, keys) {
      return keys.map(function (spec) {
        return field(spec[1], S.numberInput(cfg[section][spec[0]],
          bindCfg(section, spec[0]), { step: 'any' }), spec[2]);
      });
    }

    return [
      pageHead('Settings', 'House style, interpretation thresholds and design ' +
        'rules. Every value is a project override of the toolkit default, so a ' +
        'client with different standards changes them here rather than in code.'),

      card('House style (reports and figures)', [
        el('div.field-row', [
          field('Organisation', S.textInput(cfg.style.organisation, function (v) {
            store.set('config.style.organisation', v); render();
          })),
          field('Organisation details', S.textInput(cfg.style.organisation_details,
            function (v) { store.set('config.style.organisation_details', v); render(); })),
          field('Report font', S.textInput(cfg.style.font_name, function (v) {
            store.set('config.style.font_name', v); render();
          })),
          field('Accent colour', S.textInput(cfg.style.accent_color, function (v) {
            store.set('config.style.accent_color', v); render();
          }), 'used for headings and table header rows'),
        ]),
      ]),

      card('VES interpretation thresholds (ohm-m)', [
        el('div.field-row', numberFields('ves', [
          ['fresh_basement_min_rho', 'Fresh basement, minimum'],
          ['laterite_min_rho', 'Dry laterite, minimum'],
          ['clay_max_rho', 'Clay, maximum'],
          ['max_layers', 'Maximum layers searched'],
          ['target_fit_percent', 'Target fit error (%)'],
          ['round_drilling_depth_to_m', 'Round drilling depth to (m)'],
        ])),
        el('p.muted', 'The defaults target crystalline basement terrain. Coastal ' +
          'sedimentary sites need different ranges.'),
      ]),

      card('Pumping test defaults', [
        el('div.field-row', numberFields('pumping', [
          ['safety_factor', 'Safety factor'],
          ['design_period_days', 'Design period (days)'],
          ['available_drawdown_fraction', 'Usable share of available drawdown'],
          ['pump_submergence_min_m', 'Minimum submergence (m)'],
          ['seasonal_allowance_m', 'Dry season decline allowance (m)'],
          ['cooper_jacob_u_max', 'Cooper-Jacob u limit'],
        ])),
      ]),

      card('Borehole design rules', [
        el('div.field-row', numberFields('design', [
          ['borehole_diameter_in', 'Drilled diameter (in)'],
          ['casing_diameter_in', 'Casing diameter (in)'],
          ['screen_slot_mm', 'Screen slot (mm)'],
          ['screen_length_default_m', 'Default screen length (m)'],
          ['sanitary_seal_depth_m', 'Sanitary seal depth (m)'],
          ['gravel_pack_above_top_screen_m', 'Gravel above top screen (m)'],
          ['sump_length_m', 'Sump length (m)'],
          ['stickup_m', 'Stick-up (m)'],
          ['min_screen_below_swl_m', 'Minimum screen depth below SWL (m)'],
        ])),
      ]),

      card('AI assisted extraction', [
        el('p.muted', 'Reading a photographed field sheet needs a model, and ' +
          'there is no server here to hold a key on your behalf. Paste an ' +
          'Anthropic API key to enable it on the Scanned sheets page.'),
        field('Anthropic API key',
          S.textInput(getApiKey(), function (value) {
            setApiKey(value, credential.remember);
            render();
          }, { type: 'password', autocomplete: 'off', spellcheck: 'false',
            placeholder: 'sk-ant-…' }),
          'Held for this tab only. It is never saved with your project and ' +
          'never written to this browser\'s long-term storage.'),
        S.checkboxInput(credential.remember,
          'Keep it for this tab (cleared when the tab closes). Leave ' +
          'unticked to hold it in memory only, so a page reload asks again.',
          function (checked) {
            setApiKey(getApiKey(), checked);
            render();
          }),
        field('Model',
          S.textInput(store.get('extraction.model') || '', function (value) {
            store.set('extraction.model', String(value).trim());
          }, { placeholder: C.EXTRACTION_MODEL }),
          'Leave blank for ' + C.EXTRACTION_MODEL + '.'),
        el('div.callout.callout-warn', el('p', [
          el('strong', 'A key in a browser is a key you have exposed. '),
          'The request goes from this page straight to api.anthropic.com, so ' +
          'the key is visible to anything running in this page. It is held ' +
          'for this tab only — never in long-term storage, never in a saved ' +
          'project file, never cached by the offline worker — but that ' +
          'removes durability, not exposure. Use a key scoped to this work ' +
          'and revoke it when the job is done. Every other page works ' +
          'without one. If you need this at scale, put the call behind your ' +
          'own server and keep the key there.',
        ])),
        getApiKey() ? el('div.btn-row', [
          button('Forget the key', function () {
            forgetApiKey();
            S.toast('The key was removed from this browser.', 'ok');
            render();
          }, { variant: 'ghost' }),
        ]) : null,
      ]),

      card('Project data', [
        el('div.btn-row', [
          button('Save project file', saveProject),
          button('Open project file', openProject, { variant: 'ghost' }),
          button('Reset everything', function () {
            /* the reports waiting on this phone (PLAN.md step 7.1) are in no
             * project file, so saving the project does not keep them */
            var queued = reportQueue().length, waiting = queued + heldReports().length;
            var asked = S.modal('Reset the workspace?', [el('p',
              'This clears the site details, the uploaded sheets, every result ' +
              'and the saved copy in this browser. Save the project first if you ' +
              'want to keep it.'), waiting ? el('p.reset-reports', 'It also deletes the ' +
              waiting + ' ' + S.plural(waiting, 'report') + ' from plates and by SMS ' +
              'waiting on this phone, which no project file carries.' + (queued
                ? ' Export the ones waiting on the Asset registry page first.' : '')) : null], [
              button('Reset', async function () {
                await store.forget();
                forgetApiKey();
                /* how far a trainee has got is in no project either */
                forgetTraining();
                store.replace(blankState());
                Object.keys(derived).forEach(function (k) { derived[k] = null; });
                forgetTerrain();
                applyTheme(); renderChrome(); render();
                /* closed through its own close(), which hands the keyboard
                 * back to the page, and before the toast, which a dialog
                 * still open over the page could keep from being heard */
                asked.close();
                S.toast('Workspace reset.', 'ok');
              }, { variant: 'danger' }),
            ]);
          }, { variant: 'ghost' }),
        ]),
        el('p.muted', 'The working session is mirrored into this browser\'s ' +
          'storage so a refresh never loses fieldwork. The project file is the ' +
          'record you keep and share.'),
      ]),

      card('Storage in this browser', storageSummary()),
    ];
  };

  /* Where the session is kept, how much room it takes, and whether the
   * browser has agreed to keep it. Read when the page is drawn; the figures
   * are the browser's own estimate for this site, not this project alone. */
  function storageSummary() {
    var host = el('div', el('p.muted', 'Reading this browser\'s storage…'));
    function megabytes(bytes) {
      return bytes >= 1e9 ? (bytes / 1e9).toFixed(1) + ' GB'
        : (bytes / 1e6).toFixed(1) + ' MB';
    }
    storage.estimate().then(function (info) {
      var lines = [];
      if (info.mode === 'none') {
        lines.push(el('p', 'This browser will not keep the session (' +
          ((storage.error && storage.error.message) || 'no IndexedDB') +
          '), so nothing is autosaved here. Save a project file before ' +
          'closing the tab.'));
      } else {
        lines.push(el('p', 'The session is kept in this browser\'s IndexedDB. ' +
          'Each workbook and photograph is stored once, as a file of its own, ' +
          'and a change writes only the part of the session it changed.'));
        if (info.role === 'reader') {
          lines.push(el('p', 'Another tab is the one saving it; this tab is not.'));
        }
      }
      if (info.usage !== null && info.quota) {
        lines.push(el('p', 'In use: ' + megabytes(info.usage) + ' of about ' +
          megabytes(info.quota) + ' this browser allows this site.'));
      }
      if (info.persisted === true) {
        lines.push(el('p', 'The browser has agreed to keep it until you clear ' +
          'it yourself.'));
      } else if (info.persisted === false) {
        lines.push(el('p.muted', 'The browser may clear it if the device runs ' +
          'short of space, as it can for any site it has not agreed to keep. ' +
          'The project file is the copy to rely on.'));
      }
      S.clear(host);
      S.append(host, lines);
    });
    return host;
  }

  /* --- about ---------------------------------------------------------------- */

  PAGES.about = function () {
    return [
      pageHead('About & method', 'What this app computes, what it assumes, and ' +
        'where the numbers come from.'),
      card('What it is', [
        /* the release a bug report or a finding should name; written into the
         * bundle from pyproject.toml, so it is the same number the Python
         * package and the Streamlit app report */
        el('p.about-version', 'Version ' + (GWT.data.version || 'not recorded') +
          ' of the Groundwater Investigation Toolkit.'),
        /* the guide is a page beside the app, precached with it (PLAN.md
         * step 9.5); it opens in this tab, and its own bar leads back */
        el('p', ['How to record each field sheet, what each page is for, what to do ' +
          'when something goes wrong and what the words mean are in the ',
          el('a', { href: 'user_guide.html' }, 'User guide'),
          ', which is kept on the device with the app.']),
        el('p', 'A standalone version of the Groundwater Investigation Toolkit ' +
          'for rural water supply boreholes in Sierra Leone. It covers the whole ' +
          'project lifecycle — geophysical siting, borehole design, drilling ' +
          'records, pumping tests, water quality, costing, supervision and ' +
          'handover — and produces client-ready Word reports.'),
        el('p', 'Everything runs in this browser. Uploaded field sheets are ' +
          'read in the page, the analyses run in the browser, and the reports ' +
          'are assembled in the page. No data is sent to any server, which is ' +
          'what makes it usable on a field laptop with an intermittent ' +
          'connection.'),
        el('p', 'The long computations - the VES inversion and the pumping test ' +
          'fits - run in a background thread of the browser (a Web Worker), so ' +
          'the page stays usable while they work, shows how far they have got, ' +
          'and can stop them. Opened as a file rather than from a web address, ' +
          'the app cannot start that thread; it does the same work on the page ' +
          'itself, with the same results, and the page is busy while each ' +
          'sounding is inverted.'),
        el('p', 'Two features are the exception, and both are a button you ' +
          'press rather than something the page does on its own: looking up ' +
          'existing water points asks the Water Point Data Exchange, and the ' +
          'AI-assisted reading of a photographed field sheet sends that sheet ' +
          'to Anthropic under a key you supply. Everything else works with the ' +
          'network cable pulled out, including the CSV path for water points.'),
      ]),
      card('Methods', [
        el('h4', 'Geophysics'),
        el('p', 'Apparent resistivity comes from the measured resistance and the ' +
          'array geometric factor. The layered-earth forward model evaluates the ' +
          'Hankel transform of the Koefoed resistivity transform by direct ' +
          'Gauss-Legendre quadrature — no tabulated filter coefficients — and the ' +
          'inversion is damped least squares on the logarithms of resistivity and ' +
          'thickness. The reported fit error matches the IPI2Win ERR quantity.'),
        el('h4', 'Hydraulics'),
        el('p', 'Cooper-Jacob on the late-time straight line with the u < 0.05 ' +
          'validity check, a Theis type-curve fit, Theis recovery on residual ' +
          'drawdown, and Hantush-Bierschenk for step tests. The safe yield ' +
          'projects drawdown to the design period and applies the stated safety ' +
          'factor; it is reported as a range across the assumptions it rests on, ' +
          'because storativity and the effective well radius are not resolvable ' +
          'from a single pumped well.'),
        el('h4', 'Water quality'),
        el('p', 'Results are compared against WHO guideline values and the ' +
          'national standard, with the combined nitrate and nitrite rule applied. ' +
          'The charge balance checks the analysis itself. Corrosivity uses the ' +
          'Langelier, Ryznar, Aggressive and Larson-Skold indices and produces a ' +
          'rising-main materials recommendation.'),
        el('h4', 'Costing'),
        el('p', 'The RWSN Borehole Costing Model: line items by stage and by ' +
          "resource category, the contractor's cost separated from the client's " +
          'price, and a programme estimate that lets the successful boreholes ' +
          'carry the expected dry attempts.'),
      ]),
      card('Data sources', [
        el('ul', [
          el('li', 'WHO Guidelines for Drinking-water Quality, 4th edition with addenda.'),
          el('li', 'RWSN/Skat Cost-Effective Boreholes, and "Costing and Pricing: ' +
            'a Guide for Water Well Drilling Enterprises".'),
          el('li', 'RWSN/UNICEF "Supervising Water Well Drilling" and ' +
            '"Professional Water Well Drilling".'),
          el('li', C.phrase('maps.credit_boundaries') + '.'),
          el('li', C.phrase('maps.credit_basemap') + '.'),
          el('li', C.phrase('maps.credit_relief') + '. ' + C.phrase('terrain.relief_picture')),
          el('li', 'BGS Africa Groundwater Atlas hydrogeology of Sierra Leone (CC BY-SA 4.0).'),
          el('li', 'USGS Geologic Map of Africa.'),
          el('li', '2015 Population and Housing Census, Statistics Sierra Leone.'),
          el('li', 'Water Point Data Exchange (WPdx+), CC BY 4.0 — user supplied.'),
        ]),
        el('p.muted', 'The guideline table, the rate catalogue, the checklists ' +
          'and the separation distances are editable data files in the ' +
          'repository, so field practice can be adapted without code changes.'),
      ]),
      card('Limitations', [
        el('ul', [
          el('li', 'Resistivity models are not unique: different layer ' +
            'combinations can fit one curve almost equally well, and the depth of ' +
            'investigation is limited by the maximum electrode spacing. Only ' +
            'drilling confirms the section.'),
          el('li', 'Storativity from a single pumped well is an assumption, not ' +
            'a measurement.'),
          el('li', 'A water quality analysis describes one sample at one moment; ' +
            'microbiological quality in particular varies with season.'),
          el('li', 'Unit rates are indicative and must be confirmed locally ' +
            'before use in a tender.'),
        ]),
      ]),
      card('Also available', [
        el('p', ['This app carries every page the Streamlit version has — ' +
          'including the Depth Spine, the Portfolio and the scanned-sheet ' +
          'reader — and its engine is held to the Python package\'s own ' +
          'numbers by a parity check that runs on the real sample workbooks.']),
        el('p', ['One thing reads differently rather than less. The PDF ' +
          'text-layer reader here works from the layout of the words on the ' +
          'page; the server version uses pdfplumber, which finds a table from ' +
          'the rules drawn around it.']),
        /* and what of the terrain is not here, which "every page" would hide */
        el('p', C.phrase('terrain.python_only')),
        el('p', C.phrase('terrain.not_in_reports')),
        el('p', ['A WebAssembly build of the Streamlit app is published ' +
          'beside this one — it runs the real Python package in the browser, ' +
          'at the cost of a 60 MB first load.']),
        el('p', el('a', { href: 'wasm/', target: '_blank', rel: 'noopener' },
          'Open the WebAssembly build →')),
      ]),
    ];
  };

  /* --- training: find the fault (PLAN.md step 9.3) -------------------------- */

  /* Three results this toolkit once got wrong on its own worked examples.
   * Each is on record in ROADMAP.md with what was done about it (hydraulics-1
   * and hydraulics-2, ves-1, data-ingestion-3), and each is now an exercise:
   * the trainee is shown what the report said, as it was said, and has to
   * say what is wrong with it. The finding and the fix are not put on the
   * page until the fault is found, and a wrong answer says why it is not the
   * fault, so that every answer teaches something and none gives the right
   * one away.
   *
   * The numbers in "what the report said" are the old report's, which no
   * longer exists anywhere else, so they are written here. The numbers in
   * the finding and the fix are what the engine gives for the same sample
   * today, and tests/webapp/training.mjs holds each to the page it sends
   * the trainee to: a fix reworded in the engine fails there, not in front
   * of a class.
   *
   *   right    the option that names the fault
   *   options  [letter, the answer, why it is not the fault]
   *   sample   the worked example the exercise is about, and the page of it
   *            that shows the fix at work; none where any project will do
   */
  var TRAINING = [
    {
      key: 'storage', title: 'The 30-minute test',
      about: 'Dr. Timbo\'s Residence, pumping test',
      said: [
        'A constant discharge test at 2.93 m³/h, in a borehole cased at 5 inches.',
        'The pump ran for 30 minutes. When it stopped the water level had fallen ' +
          '32.8 m and was still falling.',
        'The report adopted a transmissivity of 1.4 m²/day and recommended a safe ' +
          'yield of 0.97 m³/h.',
      ],
      question: 'What should have stopped that yield being recommended?',
      right: 'b',
      options: [
        ['a', 'The pumping rate was too low to stress the aquifer.',
          'The rate drew the level down 32.8 m in half an hour. The borehole was ' +
          'stressed hard; the question is what that drawdown was measuring.'],
        ['b', 'The test ended while the pump was still emptying the casing, so the ' +
          'readings describe the borehole and not the aquifer.', ''],
        ['c', 'The static water level was not measured before pumping.',
          'The sheet carries a static level, and the drawdown is worked out from it.'],
        ['d', 'A constant discharge test cannot give a transmissivity; only a step ' +
          'test can.',
          'A constant discharge test is the usual way to find a transmissivity. A ' +
          'step test adds the well loss to it.'],
      ],
      finding: 'With a 5 inch casing and a specific capacity of 0.089 m³/h per metre, ' +
        'casing storage controls the drawdown for about the first 117 minutes ' +
        '(Schafer\'s rule). The test pumped for 30, entirely inside that time, so its ' +
        'curve is the casing being emptied: a Theis fit to it returns a storativity of ' +
        '0.18, where no aquifer stores more than about 0.1 of its volume. The 1.4 m²/day that was adopted came from ' +
        'a recovery line that missed the origin by 21.7 m.',
      fix: 'The toolkit now works out the casing-storage time from the casing and ' +
        'riser diameters and the specific capacity (the pumping rate over the ' +
        'drawdown at the end of the first step), and holds that no fit made inside ' +
        'that time meets the standard. It flags a storativity above 0.1, and checks ' +
        'that a recovery line passes through the origin. Where every fit fails, as ' +
        'here, the best of them is used and said to be only the best available: the ' +
        'same sheet now gives 0.39 m³/h, marked indicative, and says how long the ' +
        'test needed to run. The pumping co-pilot and the field kit give the time the pump ' +
        'must outlast before the test starts.',
      sample: 'dr_timbo', page: 'pumping',
      open: 'Load the example and open its pumping test',
    },
    {
      key: 'halfspace', title: 'The aquifer 80 m deep',
      about: 'Rokel, geophysics',
      said: [
        'Two Schlumberger soundings, each laid out to an AB/2 of 80 m.',
        'Both models end in a layer of 47 to 50 ohm-m that starts about 8 m down, ' +
          'with nothing found beneath it.',
        'The report said: water bearing zone from 8 m to 80 m, aquifer thickness ' +
          '72 m, drill to 80 m.',
      ],
      question: 'Where did the 80 m come from?',
      right: 'b',
      options: [
        ['a', 'From the bottom of the water bearing layer, which the model placed at ' +
          '80 m.',
          'The model gives that layer no bottom. It is the last layer, and a model ' +
          'lets its last layer run on downward without end.'],
        ['b', 'From the electrodes: 80 m is the largest AB/2 the crew laid out, not a ' +
          'depth at which anything was found.', ''],
        ['c', 'From the depth of a borehole nearby, used as a guide.',
          'No borehole is in this report: the two soundings are all it rests on.'],
        ['d', 'From the resistivity: ground of 47 to 50 ohm-m is water bearing to ' +
          '80 m.',
          'A resistivity says what the ground may be. It does not say how deep it ' +
          'goes.'],
      ],
      finding: 'The last layer of a model is a half-space: it has a top and no base. ' +
        'The report took the largest electrode spacing for that base and called ' +
        'everything above it aquifer. A Schlumberger sounding sees to about half of ' +
        'its largest AB/2, so these two say nothing below about 40 m, and nothing at ' +
        'all about where the layer ends.',
      fix: 'The toolkit now reports such a zone as open ended. The drilling depth ' +
        'reads "at least 40 m", a minimum, with a note that the zone continues below ' +
        'the depth of investigation, and the depth to bedrock reads "not resolved". ' +
        'The VES co-pilot asks, before the survey, for the depth the sounding has to ' +
        'see, and proposes spacings long enough to see it.',
      sample: 'rokel', page: 'ves',
      open: 'Load the example and open its soundings',
    },
    {
      key: 'longitude', title: 'The site 270 km away',
      about: 'Site details, any project',
      said: [
        'A position was read off a phone and typed into the site details as ' +
          '8.4657, 13.2317.',
        'The Streamlit app took it. The site was drawn inside Sierra Leone, about ' +
          '270 km from ' +
          'the village, and every map and report used that position.',
      ],
      question: 'What was wrong with what was typed?',
      right: 'b',
      options: [
        ['a', 'The latitude and the longitude were typed the wrong way round.',
          '8.47 degrees north is a latitude inside Sierra Leone, and it comes first, ' +
          'as the box asks.'],
        ['b', 'The longitude has lost its minus sign: Sierra Leone is west of ' +
          'Greenwich, so its longitudes are negative.', ''],
        ['c', 'The position was in degrees and minutes, not decimal degrees.',
          'These are decimal degrees. A reading in degrees and minutes carries two ' +
          'numbers for each coordinate.'],
        ['d', 'The phone\'s GPS was too inaccurate to use.',
          'A phone is good to a few metres. An error of 270 km is not a poor fix; it ' +
          'is a different place.'],
      ],
      finding: 'Typed without its sign, 13.2317 is a longitude east of Greenwich, in ' +
        'UTM zone 33 and some 2,900 km from Sierra Leone. The Streamlit app then ' +
        'relabelled the ' +
        'zone as one of Sierra Leone\'s two, which put the point back inside the ' +
        'country, though not where the village is, and said nothing.',
      fix: 'A longitude typed without its western sign is now read as western, with a ' +
        'note saying so. A position outside the country\'s two UTM zones is refused ' +
        'with a message and never moved into one, and degrees and minutes are read as ' +
        'what they are.',
      sample: null, page: 'site',
      open: 'Open Site & maps and try it',
    },
  ];

  /* How far a trainee has got: for each exercise the wrong answers given, in
   * order, and whether the fault was found. It is the trainee's and not the
   * project's, so it is in no project file; it is kept in this browser, and
   * in this tab alone where the browser will not keep it. */
  var TRAINING_KEY = 'gwt.training.v1';
  var trainingState = null;
  /* whether the browser keeps it: the page says which of the two it is */
  var trainingKept = true;

  function trainingProgress() {
    if (trainingState) return trainingState;
    trainingState = {};
    try {
      var kept = JSON.parse(localStorage.getItem(TRAINING_KEY) || '{}');
      TRAINING.forEach(function (exercise) {
        var was = kept && kept[exercise.key];
        if (!was || typeof was !== 'object') return;
        var letters = exercise.options.map(function (o) { return o[0]; });
        trainingState[exercise.key] = {
          wrong: (Array.isArray(was.wrong) ? was.wrong : []).filter(function (l, i, all) {
            return letters.indexOf(l) !== -1 && l !== exercise.right && all.indexOf(l) === i;
          }),
          found: was.found === true,
        };
      });
    } catch (e) {
      /* a record that is not ours starts from nothing and is written over;
       * storage that cannot be read at all is not being kept either */
      if (!(e instanceof SyntaxError)) trainingKept = false;
    }
    return trainingState;
  }

  function keepTraining() {
    try {
      localStorage.setItem(TRAINING_KEY, JSON.stringify(trainingState || {}));
      trainingKept = true;
    } catch (e) {
      trainingKept = false;   /* kept for this tab only, and the page says so */
    }
  }

  function forgetTraining() {
    trainingState = {};
    try { localStorage.removeItem(TRAINING_KEY); } catch (e) { /* nothing to remove */ }
  }

  /* Another tab of this browser answered, started again or reset: what this
   * tab holds is no longer the record, and writing it back at the next
   * answer would undo what the other tab did. The record is read afresh,
   * and the page drawn again if it is the one showing. The event is only
   * ever another tab's, so an answer given here does not come back round. */
  global.addEventListener('storage', function (event) {
    if (event.key !== null && event.key !== TRAINING_KEY) return;
    trainingState = null;
    if (store.get('nav') === 'training') render();
  });

  function trainingAnswer(exercise, letter) {
    var progress = trainingProgress();
    var mine = progress[exercise.key] || (progress[exercise.key] = { wrong: [], found: false });
    if (mine.found) return;
    if (letter === exercise.right) mine.found = true;
    else if (mine.wrong.indexOf(letter) === -1) mine.wrong.push(letter);
    keepTraining();
    render();
    /* the keyboard, and with it a screen reader, goes to what the answer
     * brought: the finding, or why that answer is not the fault */
    var said = document.getElementById('training-' + exercise.key + '-said');
    if (said) said.focus();
  }

  function trainingCard(exercise, number) {
    var mine = trainingProgress()[exercise.key] || { wrong: [], found: false };
    var tries = mine.wrong.length + (mine.found ? 1 : 0);
    var last = mine.wrong[mine.wrong.length - 1];
    var body = [
      el('p.muted', exercise.about),
      el('h3', 'What the report said'),
      el('ul', exercise.said.map(function (line) { return el('li', line); })),
      el('h3', { id: 'training-' + exercise.key + '-asks' }, exercise.question),
      el('div.training-options', { role: 'group',
        'aria-labelledby': 'training-' + exercise.key + '-asks' },
      exercise.options.map(function (option) {
        var wrong = mine.wrong.indexOf(option[0]) !== -1;
        var right = mine.found && option[0] === exercise.right;
        return el('button.training-option' + (wrong ? '.is-wrong' : '') +
          (right ? '.is-right' : ''), {
          type: 'button',
          /* an answer already given stays where it is and cannot be given
           * again; once the fault is found the question is closed */
          disabled: wrong || mine.found,
          onclick: function () { trainingAnswer(exercise, option[0]); },
        }, [
          el('span.training-letter', { 'aria-hidden': 'true' }, option[0].toUpperCase()),
          el('span', option[1]),
          wrong ? el('span.badge.badge-warn', 'not the fault') : null,
          right ? el('span.badge.badge-ok', 'the fault') : null,
        ]);
      })),
    ];
    if (mine.found) {
      body.push(el('div.callout.callout-ok', { id: 'training-' + exercise.key + '-said',
        tabindex: '-1' }, [
        el('p', el('strong', tries === 1 ? 'Found, at the first answer.'
          : 'Found, at answer ' + tries + ' of ' + exercise.options.length + '.')),
        el('h4', 'The finding'), el('p', exercise.finding),
        el('h4', 'What the toolkit does now'), el('p', exercise.fix),
        el('div.btn-row', [
          button(exercise.open, async function () {
            /* an example that did not load has said so itself; its page in
             * whatever project is open is not what the button promised */
            if (exercise.sample && !(await loadSample(exercise.sample))) return;
            /* loading waits for the soundings to be inverted: a trainee who
             * has gone elsewhere meanwhile is left where they went */
            if (store.get('nav') === 'training') goto(exercise.page);
          }, { variant: 'ghost' }),
        ]),
        el('p.muted', exercise.sample ? 'Loading an example replaces the project ' +
          'that is open. Save yours first if you want to keep it.'
          : 'A position converted on Site & maps becomes the site position of the ' +
          'project that is open. Try it in a project you do not mean to keep.'),
      ]));
    } else if (last) {
      var why = exercise.options.filter(function (o) { return o[0] === last; })[0][2];
      body.push(el('div.callout.callout-warn', { id: 'training-' + exercise.key + '-said',
        tabindex: '-1' }, [
        el('p', [el('strong', 'Not the fault. '), why]),
        el('p', 'Look again at what the report said, and choose another answer.'),
      ]));
    }
    return card(number + '. ' + exercise.title, body);
  }

  PAGES.training = function () {
    var progress = trainingProgress();
    var found = TRAINING.filter(function (e) { return progress[e.key] && progress[e.key].found; }).length;
    var begun = TRAINING.some(function (e) {
      return progress[e.key] && (progress[e.key].found || progress[e.key].wrong.length);
    });
    return [
      pageHead('Training: find the fault', 'Three results this toolkit once got ' +
        'wrong, on its own worked examples. Each is shown as the report gave it. ' +
        'Find what is wrong with it; the finding and what was done about it are ' +
        'shown once you have.'),
      el('div.callout.callout-info', el('p', C.phrase('training.browser_only'))),
      card('Progress', [
        el('p.training-progress', { id: 'training-progress', tabindex: '-1' },
          found + ' of ' + TRAINING.length + ' faults found'),
        el('p.muted', trainingKept ? 'Kept in this browser, not in the project: it ' +
          'is yours, and goes with no project file.'
          : 'This browser will not keep it: it lasts until this tab is closed or ' +
          'reloaded, and goes with no project file.'),
        begun ? el('div.btn-row', [
          button('Start again', function () {
            forgetTraining();
            render();
            /* the button is gone with the progress it cleared: the keyboard
             * goes to the count, which is what changed */
            var count = document.getElementById('training-progress');
            if (count) count.focus();
            S.toast('The three exercises are as they were at the start.', 'ok');
          }, { variant: 'ghost' }),
        ]) : null,
      ]),
    ].concat(TRAINING.map(function (exercise, i) { return trainingCard(exercise, i + 1); }));
  };

  /* ------------------------------------------------------------ report cards */

  function photoCard(setName, title) {
    var values = store.get('photos.' + setName) || {};
    return card(title, [
      GWT.imageSlot.gallery(setName, values, function (next) {
        store.set('photos.' + setName, next);
      }, { askPosition: askPhotoPosition }),
      photoPositionToggle(),
    ], { note: 'Photos stay on this machine and travel inside the project file.' });
  }

  function askPhotoPosition() { return !!store.get('photoPosition'); }

  /* A photograph's position comes from its own EXIF where it has one. Some
   * phones' browsers strip that before a page sees the file, so this device
   * can be asked instead, and the record says which it was. Off until it is
   * ticked: the browser asks for permission the first time. */
  function photoPositionToggle() {
    return el('div', [
      S.checkboxInput(store.get('photoPosition'),
        'Ask this device for its position when a photograph carries none',
        function (v) { store.set('photoPosition', !!v); }),
      el('p.muted', 'Each photograph keeps its capture time, its position and ' +
        'the SHA-256 of the file as attached, with where each came from.'),
    ]);
  }

  /* One photo slot for each checklist item that needs a photograph (the
   * CSV's photo column), bound to supervision.evidence. */
  function evidenceCard(items, responses) {
    var wanted = items.filter(function (item) { return item.photo_required; });
    if (!wanted.length) return null;
    var evidence = store.get('supervision.evidence') || {};
    return card('Photographs the checklist requires', [
      el('p.muted', 'The supervision record is held back until each of these ' +
        'items has a photograph, or is answered N/A. Only presence is ' +
        'checked: whether the photograph shows the work done well is for ' +
        'the supervisor to judge.'),
      el('div.img-grid', wanted.map(function (item) {
        var na = (responses[item.item_id] || {}).status === 'na';
        return GWT.imageSlot.create({
          key: item.item_id,
          label: C.stageTitle(item.checklist) + ': ' + item.section +
            (na ? ' (answered N/A)' : ''),
          hint: item.text,
          value: evidence[item.item_id] || null,
          askPosition: askPhotoPosition,
          onChange: function (v) {
            var had = !!(store.get('supervision.evidence') || {})[item.item_id];
            if (v) store.set('supervision.evidence.' + item.item_id, v);
            else store.remove('supervision.evidence.' + item.item_id);
            /* a photograph arriving or going moves the gate on this page; a
             * caption being typed does not, and redrawing would lose focus */
            if (had !== !!v) render();
          },
        });
      })),
      photoPositionToggle(),
    ], { note: 'Photos stay on this machine and travel inside the project file.' });
  }

  /* The decisions signed on the Depth Spine that a report prints, beside the
   * figures it prints them with. */
  function signOffFor(kind) {
    return C.signOffLines(kind, spineLedger(), { design: derived.design, analysis: derived.analysis,
      assessment: derived.assessment, estimate: derived.estimate });
  }

  /* Build and download a report, rasterising the on-screen figures so the
   * document carries exactly the figures the page shows. */
  /* The session, keyed as the readiness model expects it. */
  function projectState() {
    return {
      site: store.get('site'),
      /* the files this project was built from, so the gate can tell a report
       * drawn from the bundled examples from one drawn from this site's work */
      sources: store.get('sources') || {},
      drilling_log: derived.log,
      pump_analysis: derived.analysis,
      wq_assessment: derived.assessment,
      borehole_design: derived.design,
      cost_estimate: derived.estimate,
      /* the answers and the photographs, for the photo evidence the
       * supervision record needs */
      supervision: {
        responses: store.get('supervision.responses') || {},
        evidence: store.get('supervision.evidence') || {},
      },
      /* the documents issued from the project, which the draft asset record
       * carries (PLAN.md step 8.1) */
      issued: store.get('issued') || [],
    };
  }

  /* --- documents issued (PLAN.md step 8.1) ---------------------------------
   * Every document this app writes is sealed (gwt-docx.js). It is issued on
   * this device's day, as an input: the engine never reads the clock. A
   * document about the borehole is issued from every file the project holds
   * and the photographs it embeds, each listed by its SHA-256; the others
   * from the files they are drawn from (the project files pooled or in the
   * register), or from none. Its issue record goes into the project, which
   * saves it at the top of the project file, and, for a document about the
   * borehole, into its asset record where one is stored; a record stored
   * later starts from the project's, as the draft carries them. */
  function issueToday() {
    return localDate();
  }

  /* a photograph by the SHA-256 of the file as it arrived, which its
   * provenance record holds; one attached before records existed, by the
   * bytes the project keeps */
  function photoEvidence(photo) {
    var what = C.phraseTable('verification.evidence_kinds').photo;
    var name = photo.name || photo.caption || photo.label || '';
    var held = photo.provenance && photo.provenance.sha256;
    if (typeof held === 'string' && /^[0-9a-f]{64}$/.test(held)) {
      return { what: what, name: name, sha256: held };
    }
    return C.evidenceEntry(what, name, S.base64ToBytes(photo.dataUrl));
  }

  /* a project file pooled on the Portfolio page or read into the register */
  function projectFileEvidence(name, text) {
    return C.evidenceEntry(C.phraseTable('verification.evidence_kinds').project, name,
      new TextEncoder().encode(text));
  }

  /* What a document of this kind is issued on and from: options.photos are
   * the photographs it embeds, options.files more evidence entries. */
  function issueFor(kind, options) {
    var opts = options || {};
    var kinds = C.phraseTable('verification.evidence_kinds');
    var evidence = [];
    if (C.BOREHOLE_KINDS.indexOf(kind) >= 0) {
      var sources = store.get('sources') || {};
      SOURCE_ROLES.forEach(function (role) {
        var source = sources[role];
        if (source && source.b64) {
          evidence.push(C.evidenceEntry(kinds[role], source.name || role, S.base64ToBytes(source.b64)));
        }
      });
    }
    (opts.photos || []).forEach(function (photo) {
      if (photo && photo.dataUrl) evidence.push(photoEvidence(photo));
    });
    return { issued_on: issueToday(), evidence: evidence.concat(opts.files || []),
      calibration: config().calibration || null };
  }

  /* the photographs a report of this kind embeds, as buildReport embeds
   * them: on the supervision record, those attached to the checklist's
   * items, then the page's photo plate */
  function reportPhotos(kind) {
    /** @type {Array<*>} */
    var photos = [];
    if (kind === 'supervision') {
      var evidence = store.get('supervision.evidence') || {};
      C.loadChecklists().forEach(function (item) {
        var photo = evidence[item.item_id];
        if (photo && photo.dataUrl) photos.push(photo);
      });
    }
    return photos.concat(GWT.imageSlot ? GWT.imageSlot.collect(store.get('photos.' + kind), kind) : []);
  }

  /* what a toast says of a document built: its code */
  function codeWords(record) {
    return record ? ' ' + C.phrase('verification.cover_code', { code: record.code }) + '.' : '';
  }

  function savedWords(filename, record) {
    return 'Saved ' + filename + '.' + codeWords(record);
  }

  /* The documents built in this session, the latest under each file name,
   * for the evidence bundle (PLAN.md step 8.3). Held in memory only: a
   * project file does not carry them, so after a reload the documents
   * issued earlier are added on the Handover page. */
  /** @type {Object<string, {name: string, bytes: Uint8Array, kind: string, sha256: string}>} */
  var issuedThisSession = Object.create(null);

  /* the issue record of a document just built, kept, with the document
   * itself for this session's bundle; returns the record */
  function recordIssue(record, name, bytes) {
    if (!record) return null;
    if (name && bytes) {
      issuedThisSession[name] = { name: name, bytes: new Uint8Array(bytes), kind: record.kind,
        sha256: record.sha256 };
    }
    store.set('issued', C.cleanIssueRecords((store.get('issued') || []).concat([record])));
    var stored = store.get('asset');
    var asset = stored && C.BOREHOLE_KINDS.indexOf(record.kind) >= 0 ? C.assetFromDict(stored) : null;
    if (asset) {
      asset.documents = C.cleanIssueRecords((asset.documents || []).concat([record]));
      store.set('asset', asset);
    }
    return record;
  }

  /* The asset record, the documents issued and the identifier typed for the
   * handover sheet are one borehole's. They stayed when another hole's log was
   * loaded, whose handover sheet and record then had the last one's
   * identifier. They are put away under their hole, as its design is
   * (takeHole), and come back with its log. A log that puts the borehole where
   * a record says it is, is of that borehole, corrected. The desktop app's
   * take_records does the same. */
  function takeRecords() {
    var log = derived.log, hole = C.holeKey(log);
    if (!log || hole === C.holeKey({ site: {} })) return;
    var held = store.get('records') || {}, others = Object.assign({}, held.others);
    var asset = store.get('asset') || null, handover = store.get('handover') || {}, id = '';
    var placed = log.site && S.isNum(log.site.easting) && S.isNum(log.site.northing);
    try { id = C.mintAssetId(placed ? log.site : store.get('site')); } catch (e) { /* no position: no identifier */ }
    if (held.hole && held.hole !== hole && !(id && asset && asset.asset_id === id)) {
      others[held.hole] = { asset: asset, issued: store.get('issued') || [], assetId: handover.assetId || '' };
      var key = [hole].concat(Object.keys(others)).filter(function (k) {
        var kept = Object.prototype.hasOwnProperty.call(others, k) ? others[k] : null;
        return kept && (k === hole || (id && kept.asset && kept.asset.asset_id === id));
      })[0];
      var own = key === undefined ? {} : others[key];
      delete others[key];
      store.set('asset', own.asset || null);
      store.set('issued', C.cleanIssueRecords(own.issued || []));
      store.set('handover', Object.assign({}, handover, { assetId: own.assetId || '' }));
    }
    store.set('records', { hole: hole, others: others });
  }

  /* The issue records of every borehole of this project, for a document that
   * is checked against them: those in hand, and those put away. */
  function heldIssueRecords() {
    var others = (store.get('records') || {}).others || {};
    return Object.keys(others).reduce(function (all, hole) {
      return all.concat(C.issueRecordsOf(others[hole]));
    }, C.issueRecordsOf({ issued: store.get('issued') || [], asset: store.get('asset') }));
  }

  function reportReadiness(kind) {
    var state = projectState();
    /* What the report's decision numbers are read from (PLAN.md step 3.6),
     * worked out only for the report that prints them: the odds read the
     * map layers, and the cost distribution is sampled. The pumping numbers
     * come with the analysis already in the state. */
    if (kind === 'geophysical' && (derived.interpretations || []).length) {
      state.interpretations = derived.interpretations;
      state.model_ranges = (derived.inversions || []).map(rangeFor);
      state.odds = surveyOdds();
      /* at both points where the report offers two it cannot separate; an
       * order the analyst set names one, as the report does */
      state.points = (store.get('ves.preferredOrder') || []).length ? null
        : C.recommendedPoints(derived.interpretations, config());
    }
    if (kind === 'costing') {
      var costed = costSpreads();
      state.cost_distribution = costed ? costed.single : null;
    }
    return C.assessReadiness(state, kind,
      (store.get('overrides') || {})[kind] || {});
  }

  /* Deliberately never disables the button. An analyst who needs an interim
   * document will produce one either way; what matters is that the document
   * says what it rests on. */
  function readinessPanel(kind) {
    var readiness = reportReadiness(kind);
    if (readiness.state === 'ready') {
      return el('div.callout.callout-ok', el('p', readiness.summary));
    }
    var tone = readiness.state === 'ready_with_overrides' ? 'warn' : 'bad';
    var items = readiness.unmet.map(function (req) {
      return { level: 'error', message: req.title + ' — ' + req.detail };
    }).concat(readiness.overridden.map(function (req) {
      var who = req.override_by ? ' (' + req.override_by + ')' : '';
      return { level: 'warning', message: req.title + ' — overridden' + who +
        ': ' + (req.override_reason || 'no reason recorded') };
    }));
    var nodes = [
      el('div.callout.callout-' + tone, el('p', readiness.summary)),
      S.checkList(items),
    ];
    if (readiness.unmet.length) {
      nodes.push(el('p.muted', 'The report will still be produced, stamped ' +
        'PROVISIONAL and listing these items. To issue it as an interim ' +
        'document instead, record who is issuing it and why.'));
      var by = '', why = '';
      nodes.push(field('Issued by',
        S.textInput('', function (v) { by = String(v).trim(); },
          { placeholder: 'Name' }), ''));
      nodes.push(field('Reason',
        S.textInput('', function (v) { why = String(v).trim(); },
          { placeholder: 'Why this is being issued now' }), ''));
      nodes.push(el('div.btn-row', [
        button('Record override', function () {
          /* A named issuer is the whole point of an override: it is somebody's
           * authority standing in for the missing evidence, and an unsigned
           * one is nobody's. */
          if (!by || !why) {
            S.toast('An override needs who is issuing the report and why.',
              'warn');
            return;
          }
          var all = Object.assign({}, store.get('overrides') || {});
          var forKind = {};
          readiness.unmet.forEach(function (req) {
            forKind[req.key] = { reason: why, by: by };
          });
          all[kind] = forKind;
          store.set('overrides', all);
          render();
        }, { variant: 'ghost' }),
      ]));
    }
    if (readiness.overridden.length) {
      nodes.push(el('div.btn-row', [
        button('Clear overrides', function () {
          var all = Object.assign({}, store.get('overrides') || {});
          delete all[kind];
          store.set('overrides', all);
          render();
        }, { variant: 'ghost' }),
      ]));
    }
    if (readiness.assumptions.length) {
      nodes.push(el('p.muted', 'Assumptions carried into this report: ' +
        readiness.assumptions.join('; ')));
    }
    return el('div', nodes.filter(Boolean));
  }

  /* ----------------------------------------- the survey's own report figures */

  /* The point the whole report argues for: reporting/geophysical.py
   * _preferred, which is the lowest rank, then the highest score, then the
   * identifier. The study-area caption names it, and a caption naming a
   * different peg from the one the conclusions recommend is a rig sent to the
   * wrong place. */
  function preferredInterpretation(interpretations) {
    var best = null;
    (interpretations || []).forEach(function (interp) {
      if (best === null) { best = interp; return; }
      var rank = interp.rank || 99, bestRank = best.rank || 99;
      if (rank !== bestRank) {
        if (rank < bestRank) best = interp;
        return;
      }
      var score = Number(interp.score) || 0, bestScore = Number(best.score) || 0;
      if (score !== bestScore) {
        if (score > bestScore) best = interp;
        return;
      }
      if (String(interp.sounding_id) < String(best.sounding_id)) best = interp;
    });
    return best;
  }

  /* The largest distance between any two positioned soundings, in km:
   * reporting/geophysical.py _survey_spread_km. Pegs kilometres apart are not
   * one site, and the caption says so rather than leaving a reader to measure
   * it off the scale bar. */
  function surveySpreadKm(interpretations) {
    var points = [], a, b, widest = 0;
    (interpretations || []).forEach(function (interp) {
      var pos = soundingLatLon(interp);
      if (pos) points.push(pos);
    });
    for (a = 0; a < points.length; a += 1) {
      for (b = a + 1; b < points.length; b += 1) {
        widest = Math.max(widest, C.geodesicDistanceM(
          points[a].lat, points[a].lon, points[b].lat, points[b].lon));
      }
    }
    return widest / 1000.0;
  }

  /* The borehole sheet as both drilling reports carry it: named for what it
   * is and for the borehole, with who had it drilled, who drilled it and how,
   * and the pump on record (design/drawing.py sheet_heading). It went out with
   * none of them, and with a handpump whatever pump was recorded. */
  function designSheetFigure(site) {
    var design = derived.design, log = derived.log;
    var place = site || {};
    var reference = (log && log.borehole_ref) || '';
    return charts.boreholeDesign(design, log, {
      title: (design.as_built ? 'As-built borehole record' : 'Borehole design') +
        (place.community ? ' - ' + place.community : '') + (reference ? ' (' + reference + ')' : ''),
      header_pairs: [['Client', place.client], ['Contractor', place.contractor],
        ['Method', log && log.drilling_method], ['Status', log && log.status]],
      pump_type: store.get('handover.pumpType') || '',
    });
  }

  /* The study-area map that opens the Python geophysical report, with the
   * caption reporting/geophysical.py gives it. The browser drew this map for
   * the Site page but no report carried it, so the browser's geophysical
   * report opened on a district locator and never showed the reader the
   * ground the survey actually covered, or which peg the star is on. */
  async function studyAreaFigure(interpretations) {
    var node = studyAreaNode({ surveyOnly: true });
    if (!node) return null;
    var site = store.get('site') || {};
    var preferred = preferredInterpretation(interpretations);
    /* worded from what the map actually carries: the soundings with a
     * position, the star only where the ranking gives one and the point has
     * a position to draw it at */
    var beyond = JSON.parse(node.getAttribute('data-beyond') || '[]');
    var marked = (interpretations || []).filter(function (interp) {
      return !!soundingLatLon(interp) && beyond.indexOf(interp.sounding_id) < 0;
    }).map(function (interp) { return interp.sounding_id; });
    var ves = config().ves;
    var leaders = C.assessSiting(interpretations || [], ves).slice(0, 2)
      .map(function (r) { return r.sounding_id; });
    var caption = C.studyAreaCaption(site.community || 'the project area', marked,
      preferred ? preferred.sounding_id : '', leaders, surveyTie(interpretations), hasInset(node), beyond);
    var spread = surveySpreadKm(interpretations);
    if (spread > 5.0) {
      caption += ' The survey points are up to ' + C.pyFixed(spread, 1) +
        ' km apart, which is unusually far for one site; the positions should ' +
        'be checked against the field notes.';
    }
    caption += ' ' + studyAreaSources(node);
    return { image: await charts.toPng(node), caption: caption, widthCm: 14 };
  }

  /* A figure the chart layer returned nothing for, with no reason from the
   * engine, is a defect in the drawing rather than a refusal the survey
   * earned. It is still named in the "not drawn" list, because a figure that
   * disappears without a word reads as one nobody attempted. */
  function figureRefusal(reason) {
    return reason || 'the figure could not be drawn from these data';
  }

  /* The maps and sections built from this survey's own soundings, mirroring
   * reporting/geophysical.py _add_subsurface_figures: the four subsurface
   * maps, the geoelectric section and the apparent-resistivity
   * pseudo-section, in that order, each attempted on its own so that none of
   * them costs the report the others - a survey whose curves never reached
   * basement has no depth-to-bedrock map but still has an aquifer thickness
   * map. What could not be drawn is carried back with it: the reason is
   * usually a GPS position nobody recorded, which a reviewer can ask for,
   * and a figure missing without a word reads as "the survey did not attempt
   * this". The captions of the maps and the pseudo-section are the engine's,
   * written from what each figure shows (C.subsurfaceCaption,
   * C.pseudosectionCaption), and the section's is shared text. Returns null
   * where the Python writes no section at all: with fewer than two positioned
   * soundings there is nothing to say about the ground between them.
   * `profileRefusal` is why the ground profile of section 3 was not drawn,
   * listed first as the Python lists it.
   *
   * Every interpretation goes to the maps and the section, positioned or
   * not: the engine places them in one zone, and a refusal can then say
   * which soundings lack a position and which lack the value. */
  async function subsurfaceFigures(interpretations, soundings, profileRefusal) {
    if (!C.subsurfaceFiguresApply(interpretations)) return null;
    var all = interpretations || [];
    var site = store.get('site') || {};
    var zone = site.utm_zone || C.surveyZone(all) || 28;
    var made = [], notDrawn = [], i, svg, anySurface = false;
    if (profileRefusal) notDrawn.push('ground profile: ' + profileRefusal);

    var maps = charts.subsurfaceMaps(all, { zone: zone });
    for (i = 0; i < maps.length; i += 1) {
      if (maps[i].reason || !maps[i].svg) {
        notDrawn.push(maps[i].name + ': ' + figureRefusal(maps[i].reason));
      } else {
        anySurface = anySurface || !!maps[i].data.surface_said;
        made.push({
          image: await charts.toPng(maps[i].svg),
          caption: maps[i].data.caption,
        });
      }
    }

    var section = C.geoelectricSectionGeometry(all, {});
    svg = section.reason ? null : charts.geoelectricSection(section);
    if (svg) {
      made.push({ image: await charts.toPng(svg),
        caption: C.phrase('ves.section_caption') });
    } else {
      notDrawn.push('geoelectric section: ' + figureRefusal(section.reason));
    }

    /* the traverse is built before the pseudo-section, as the report builds
     * it, so a traverse that cannot be placed is the reason printed against
     * the pseudo-section rather than an evenly spaced section drawn under a
     * note saying no positions were recorded */
    var profile = C.traverseProfile(all);
    var pseudo = C.pseudosectionGeometry(soundings || [], profile);
    svg = pseudo.reason ? null : charts.apparentPseudosection(pseudo);
    if (svg) {
      made.push({ image: await charts.toPng(svg),
        caption: C.pseudosectionCaption(C.spacingName(soundings || []), profile) });
    } else {
      notDrawn.push('apparent-resistivity pseudo-section: ' +
        figureRefusal(pseudo.reason));
    }

    /* whether any map in the section has an interpolated surface, for the
     * sentence the section opens on: it promised surfaces over three
     * collinear soundings whose maps had none */
    return { figures: made, notDrawn: notDrawn, anySurface: anySurface };
  }

  /* The drill-target suitability map, mirroring the figure path of
   * reporting/geophysical.py _suitability_block: the scored points on the
   * ground they were surveyed on, coloured by the confidence-weighted score,
   * with the recommended target starred and its grid coordinates beside it,
   * and the caption the state of the figure earns.
   *
   * The engine scores the points from the same assess_siting() the ranked
   * table is built from, so the colour of a peg and the row that ranks it
   * cannot tell a reader two different stories about which peg to drill.
   *
   * Returns null exactly where the Python draws no map - no scored point, or
   * no scored point carrying a recorded position - and the report then says
   * nothing at all, because _suitability_block writes no "not drawn" line for
   * this figure. The subsurface maps below list their refusals; naming this
   * one among them would put a sentence in a client document that the
   * package never writes. A null from the chart layer is the same silence for
   * the same reason: it can only mean a defect in the drawing, and there is
   * no wording for that here which would not read as a refusal the survey
   * earned. */
  async function suitabilityMapFigure(interpretations) {
    var map = suitabilityMapNode(interpretations);
    return map && { image: await charts.toPng(map.svg), caption: map.caption };
  }

  /* The map itself, {svg, caption}, which the soundings page shows too. */
  function suitabilityMapNode(interpretations) {
    var site = store.get('site') || {};
    var data = C.suitabilityMapData(interpretations, {
      ves: config().ves,
      /* site.utm_zone or infer_zone_for_sierra_leone(map_points[0].easting),
       * which is what the engine does for a null zone: two eastings in
       * different zones are not comparable numbers, and a map that does not
       * say which zone it is in cannot be walked back to. */
      zone: site.utm_zone || null,
    });
    if (!data) return null;
    var svg = charts.suitabilityMap(data);
    if (!svg) return null;
    /* the caption travels with the figure because it is a claim about this
     * figure: whether a star marks the target, whether the colour between the
     * pegs is interpolated ground or no ground at all, and whether the pegs
     * have more than their names beside them */
    return { svg: svg, caption: !svg.querySelector('[data-labels="names"]') ? data.caption
      : C.suitabilityMapCaption(Object.assign({ names_only: true }, data.state)) };
  }

  /* The ground surface along the traverse, from the level the crew recorded
   * at each sounding: reporting/geophysical.py _ground_profile_figure, drawn
   * with mapping/subsurface.py ground_profile_along_traverse.
   *
   * Returns {figure, refusal}. Omitted in silence where the Python omits it -
   * fewer than two soundings carrying a position and an elevation, so there
   * is no profile to be missing. Refused with the engine's reason where the
   * traverse cannot be placed or every gap between levels is wider than the
   * soundings reach, and the reason goes on the "not drawn" list: the
   * profile used to draw Rokel's 71 to 68 m slope across 20.7 km that the
   * section beside it refused. */
  async function groundProfileFigure(interpretations) {
    var data = C.groundProfileData(interpretations);
    if (!data) return { figure: null, refusal: '' };
    if (data.reason) return { figure: null, refusal: data.reason };
    var svg = charts.groundProfile(data);
    if (!svg) return { figure: null, refusal: '' };
    return {
      figure: { image: await charts.toPng(svg), caption: data.caption },
      refusal: '',
    };
  }

  function reportCard(title, kind, description, extra) {
    return card(title, [
      el('p.muted', description),
      readinessPanel(kind),
      el('div.btn-row', [
        button('Build ' + title + ' (.docx)', function (event) {
          buildReport(kind, extra, event.target);
        }),
      ]),
    ]);
  }

  /* What a report is made of. A result worked out again is a new object, and
   * what is typed is compared by what it says. */
  function reportMadeOf() {
    return [derived.log, derived.test, derived.analysis, derived.sample, derived.assessment,
      derived.design, derived.estimate, derived.programme, derived.interpretations].concat(
      ['site', 'config', 'spine.ledger', 'handover', 'supervision', 'seasonal', 'ves', 'overrides']
        .map(function (key) { return JSON.stringify(store.get(key)); }));
  }

  /* A report takes some seconds, and the rest of the app is live meanwhile: a
   * screen moved on another page was drawn in it above the signature of the
   * design before. Such a report goes to nobody. It is made again of what
   * there is now, or not at all where another project was opened. */
  async function buildReport(kind, extra, node) {
    var host = node ? node.closest('.card') : $('#page-host');
    var project, madeOf, overtaken = false;
    function changed() {
      return reportMadeOf().some(function (part, i) { return part !== madeOf[i]; });
    }
    /* the document writer, and the maps every report opens on; the page has
     * usually loaded the rest already, but a report can be asked for from
     * anywhere */
    try {
      await need(REPORT_BUNDLES);
    } catch (e) {
      S.toast('Could not build the report: ' + e.message, 'error');
      return;
    }
    /* Every figure this builds goes into a .docx, so it is painted for paper
     * rather than for the theme the app happens to be in; the default theme
     * is dark, and clients were sent maps and drawings on a black ground. */
    charts.usePrintPalette(true);
    try {
      await S.withBusy(host, 'Building the report…', async function () {
        project = store.state;
        madeOf = reportMadeOf();
        var cfg = config();
        var context = {
          style: cfg.style, site: store.get('site'),
          signOff: signOffFor(kind),
          readiness: reportReadiness(kind),
          issue: issueFor(kind, { photos: reportPhotos(kind) }),
        };
        /* every report opens on where it is; the three reports that argue
         * from the ground carry the aquifer and geology setting too */
        var setting = async function () {
          context.site = store.get('site');
          context.areaNote = areaNote();
          context.areaMaps = await areaFigures(
            kind === 'geophysical' || kind === 'completion' || kind === 'handover',
            kind === 'geophysical' ? null : []);
        };
        /* the report on a test or a sample is about the place its sheet names,
         * which may be another hole's than the log in hand */
        var elsewhere = kind === 'pumping' ? placeOfAnother(derived.test)
          : kind === 'quality' ? placeOfAnother(derived.sample) : null;
        await (elsewhere ? withSite(elsewhere, setting) : setting());
        if (kind === 'pumping' && derived.analysis) {
          context.seasonal = currentSeasonal(derived.analysis);
        }
        var builder;
        var figures = [];

        if (kind === 'geophysical') {
          if (!derived.interpretations || !derived.interpretations.length) {
            throw new Error('No sounding has been interpreted yet.');
          }
          /* The geology paragraph, from the map under the site, through the
           * engine's port of _geology_for. Nothing set it, so every browser
           * report said "crystalline basement" - on the Bullom sands too,
           * beside its own figures showing the Bullom Group and an
           * intergranular aquifer. */
          context.geologyNote = C.geologyParagraph(context.site, siteLatLon());
          context.prospectsNote = C.groundProspects(siteLatLon());
          context.onSediment = C.onSediment(siteLatLon());
          for (var i = 0; i < derived.inversions.length; i++) {
            var result = derived.inversions[i];
            /* off the interpretation, which was pushed with this inversion; a
             * sounding that failed to invert is in neither list, so indexing
             * derived.soundings here captioned one sounding's figures with
             * another sounding's name */
            var id = derived.interpretations[i].sounding_id;
            var sampled = rangeFor(result);
            figures.push({
              soundingId: id,
              image: await charts.toPng(charts.vesCurve(result, { hover: false,
                fan: sampled ? sampled.fan_curves : null,
                sounding: derived.soundings.find(function (s) { return s.sounding_id === id; }) })),
              caption: 'Sounding curve and fitted model for ' + id +
                (sampled ? '. ' + C.modelRangeCaption(sampled) : ''),
            });
            /* one depth for every figure of this sounding's model, in both
             * engines: the depth of investigation, or deeper where a fitted
             * interface lies below it (ves/plots.py model_depth_m). The panel
             * was drawn to the larger of the depth of investigation and 20 m,
             * a rule no other figure used, under a caption saying it was
             * drawn to the depth of investigation. */
            var doi = derived.interpretations[i].investigation_depth_m;
            /* the fan and the drilling depth's band on the model, as
             * ves/plots.py draws them on its model panel (PLAN.md step 3.6) */
            var drillBand = C.drillingDepthBand(sampled);
            figures.push({
              soundingId: id,
              image: await charts.toPng(charts.layeredModel(result.model, {
                maxDepth: C.modelDepthM(result.model, doi),
                investigationDepth: doi, interpretation: derived.interpretations[i],
                fan: sampled ? sampled.fan : null, drillBand: drillBand,
              })),
              caption: 'Layered earth model for ' + id + ', drawn ' +
                C.drawnDepthText(result.model, doi) + '.' +
                (drillBand ? ' ' + C.drillingBandCaption() : ''), widthCm: 9,
            });
            /* The interpreted layer column, which _sounding_block draws with
             * ves/plots.py plot_model_pseudosection. The staircase above
             * plots resistivity against depth; this is the same model drawn
             * as ground, to scale and coloured on the resistivity bar, and
             * the browser's report had no figure a reader could lay two
             * soundings side by side on. A model with no layers has no column
             * to draw, and the chart layer says so by returning nothing. */
            var layerSection = charts.modelPseudosection(result.model, {
              investigationDepth: doi || null,
              title: 'Layer section at ' + id,
            });
            if (layerSection) {
              figures.push({
                soundingId: id,
                image: await charts.toPng(layerSection),
                caption: 'Interpreted one-dimensional layer section at point ' +
                  id + ': the resistivity and thickness of each fitted layer, ' +
                  'drawn ' + C.drawnDepthText(result.model, doi) + '.',
              });
            }
          }
          /* The study-area map the Python report opens on, ahead of the
           * district locator: it is the only figure in the document that
           * shows the survey points on the ground they were shot on. */
          var studyArea = await studyAreaFigure(derived.interpretations);
          if (studyArea) {
            context.areaMaps = [studyArea].concat(context.areaMaps || []);
          }
          /* The ground the survey was shot on, from the levels the crew
           * recorded: section 3.1 carries it in the Python report, and the
           * browser's report had no figure showing whether the traverse runs
           * up a slope or along a valley floor. Null where the Python draws
           * nothing, and the writer then prints nothing; where the engine
           * refuses it, the reason joins the "not drawn" list below. */
          var ground = await groundProfileFigure(derived.interpretations);
          context.groundProfile = ground.figure;
          /* The drill-target map: the one figure in the document that shows
           * which peg the recommendation is on, rather than naming it. */
          context.suitabilityMap = await suitabilityMapFigure(derived.interpretations);
          /* The soundings this report covers are the ones that inverted,
           * which is the list the Python report holds: inputs.soundings is
           * zipped with the inversions. A sounding that would not invert has
           * no block in the document, so its readings do not belong in the
           * document's pseudo-section either. */
          var interpreted = {};
          derived.interpretations.forEach(function (interp) {
            interpreted[interp.sounding_id] = true;
          });
          var reported = (derived.soundings || []).filter(function (sounding) {
            return interpreted[sounding.sounding_id] === true;
          });
          context.subsurface = await subsurfaceFigures(derived.interpretations,
            reported, ground.refusal);
          /* the soundings carry the instrument and the array the field-work
           * section names and the warnings their sheets raised, which the
           * annex lists; the inversions, in lockstep with the interpretations,
           * carry the array and the models tried */
          context.soundings = reported;
          context.inversions = derived.inversions;
          context.interpretations = derived.interpretations;
          /* the range of each sounding's models, where one was sampled with
           * the settings in force; null where none was */
          context.ranges = derived.inversions.map(rangeFor);
          context.figures = figures;
          context.preferredOrder = store.get('ves.preferredOrder');
          /* the ranked table and the suitability map beside it are scored
           * with the same settings, as reporting/geophysical.py scores them:
           * with the table on the defaults and the figure on the project's,
           * a project carrying a custom fractured-zone resistivity got a
           * table calling one peg first and a star on another, under one
           * heading */
          context.ves = cfg.ves;
          /* the chance of a working borehole at each point, which the
           * report prints under the suitability score */
          context.odds = surveyOdds();
          /* the cost distribution, where the cost has been estimated, which
           * prices one more measurement under the odds (PLAN.md step 3.5) */
          var costed = costSpreads();
          context.costDistribution = costed ? costed.single : null;
          builder = await docx.geophysicalReport(context);

        } else if (kind === 'completion') {
          if (!derived.design && !derived.log) {
            throw new Error('There is no drilling log and no borehole design yet.');
          }
          /* tagged design: true, so that the writer finds it and captions it
           * by who placed the screens. The width is the one it is laid out
           * at, which is what its lettering is sized for: at 12 cm the
           * driller's words printed at 5 point */
          if (derived.design) {
            figures.push({
              image: await charts.toPng(designSheetFigure(context.site)),
              widthCm: 16, design: true,
            });
          }
          GWT.imageSlot.collect(store.get('photos.completion'), 'completion')
            .forEach(function (photo) {
              figures.push({ image: photo, caption: photo.caption, widthCm: 12 });
            });
          context.log = derived.log || {};
          context.design = derived.design;
          /* the completion report's later sections: the test, the
           * installation, the water and what to do about it */
          context.analysis = derived.analysis;
          context.assessment = derived.assessment;
          context.pumpType = store.get('handover.pumpType') || '';
          context.figures = figures;
          /* the bands are worded with the reserve the analysis took */
          context.config = cfg;
          builder = await docx.completionReport(context);

        } else if (kind === 'pumping') {
          if (!derived.analysis) throw new Error('No pumping test has been analysed.');
          figures.push({
            image: await charts.toPng(charts.testOverview(derived.test,
              derived.analysis, { hover: false })),
            caption: 'Water level through the pumping and recovery phases',
          });
          /* the flow regime first, as the report reads it first */
          var diagFig = charts.diagnostic(derived.analysis, { hover: false });
          if (diagFig) figures.push({ image: await charts.toPng(diagFig),
            caption: 'Drawdown and its Bourdet derivative on log-log axes, with ' +
              "the flow regimes the derivative's slope names" });
          var cjFig = charts.cooperJacob(derived.analysis, { hover: false });
          if (cjFig) figures.push({ image: await charts.toPng(cjFig),
            caption: 'Cooper-Jacob straight line fit' });
          var recFig = charts.recovery(derived.analysis, { hover: false });
          if (recFig) figures.push({ image: await charts.toPng(recFig),
            caption: 'Theis recovery analysis' });
          var stepCurves = charts.stepDrawdown(derived.test, { hover: false });
          if (stepCurves) figures.push({ image: await charts.toPng(stepCurves),
            caption: 'Step drawdown curves' +
              (C.hasDischarge(derived.test) ? '' : ' (discharge pending)') });
          var stFig = charts.stepTest(derived.analysis);
          if (stFig) figures.push({ image: await charts.toPng(stFig),
            caption: 'Step drawdown analysis' });
          GWT.imageSlot.collect(store.get('photos.pumping'), 'pumping')
            .forEach(function (photo) {
              figures.push({ image: photo, caption: photo.caption, widthCm: 12 });
            });
          context.analysis = derived.analysis;
          context.figures = figures;
          context.config = cfg;
          builder = await docx.pumpingReport(context);

        } else if (kind === 'quality') {
          if (!derived.assessment) throw new Error('No water quality analysis loaded.');
          var piperFig = charts.piper([derived.sample]);
          if (piperFig) figures.push({ image: await charts.toPng(piperFig),
            caption: 'Piper trilinear diagram', widthCm: 13 });
          var stiffFig = charts.stiff(derived.sample);
          if (stiffFig) figures.push({ image: await charts.toPng(stiffFig),
            caption: 'Stiff diagram', widthCm: 11 });
          GWT.imageSlot.collect(store.get('photos.quality'), 'quality')
            .forEach(function (photo) {
              figures.push({ image: photo, caption: photo.caption, widthCm: 11 });
            });
          context.assessment = derived.assessment;
          context.figures = figures;
          builder = await docx.qualityReport(context);

        } else if (kind === 'costing') {
          if (!derived.estimate) throw new Error('There is no cost estimate yet.');
          figures.push({
            image: await charts.toPng(charts.costBreakdown(derived.estimate,
              { mode: 'stage' })),
            caption: 'Direct cost by construction stage',
          });
          figures.push({
            image: await charts.toPng(charts.costBreakdown(derived.estimate,
              { mode: 'category' })),
            caption: 'Direct cost by resource category',
          });
          if (derived.programme) {
            figures.push({
              image: await charts.toPng(charts.programmeGantt(derived.programme)),
              caption: 'Indicative programme of works',
            });
          }
          /* the planning figure beside the bill of quantities (step 3.4) */
          var spreads = costSpreads();
          var marks = C.phraseTable('cost_range.marks');
          if (spreads) {
            context.distribution = spreads.single;
            /* what one more measurement is worth, priced with it (step 3.5) */
            context.measurements = surveyMeasurements(spreads.single);
            context.distributionFigure = {
              image: await charts.toPng(charts.costDistribution(spreads.single.curve,
                costMarks(spreads.single, false), { title: marks.title })),
              caption: C.phrase('cost_range.figure_caption'),
            };
            if (spreads.programme) {
              context.programmeDistribution = spreads.programme;
              context.programmeDistributionFigure = {
                image: await charts.toPng(charts.costDistribution(spreads.programme.curve,
                  costMarks(spreads.programme, true), { title: marks.programme_title })),
                caption: C.phrase('cost_range.programme_figure_caption'),
              };
            }
          }
          context.estimate = derived.estimate;
          context.programme = derived.programme;
          context.figures = figures;
          builder = await docx.costingReport(context);

        } else if (kind === 'supervision') {
          var items = C.loadChecklists();
          context.items = items;
          context.responses = store.get('supervision.responses') || {};
          context.evaluation = C.evaluateChecklist(items, context.responses);
          context.fieldChecks = (extra && extra.fieldChecks) || [];
          context.notes = store.get('supervision.notes') || [];
          context.boreholeRef = (derived.log && derived.log.borehole_ref) ||
            (derived.test && derived.test.borehole_ref) || '';
          /* the photographs the checklist requires, each listed with its
           * provenance and embedded ahead of the general photo plate */
          var evidence = store.get('supervision.evidence') || {};
          context.evidence = items.filter(function (item) {
            return evidence[item.item_id] && evidence[item.item_id].dataUrl;
          }).map(function (item) {
            var photo = evidence[item.item_id];
            figures.push({ image: photo, caption: photo.caption || item.text, widthCm: 12 });
            return { item: item, photo: photo };
          });
          GWT.imageSlot.collect(store.get('photos.supervision'), 'supervision')
            .forEach(function (photo) {
              context.evidence.push({ item: null, photo: photo });
              figures.push({ image: photo, caption: photo.caption, widthCm: 13 });
            });
          context.figures = figures;
          builder = await docx.supervisionReport(context);

        } else if (kind === 'handover') {
          if (derived.design) {
            /* captioned by the writer, as in the completion report */
            figures.push({
              image: await charts.toPng(designSheetFigure(context.site)),
              widthCm: 16, design: true,
            });
          }
          GWT.imageSlot.collect(store.get('photos.handover'), 'handover')
            .forEach(function (photo) {
              figures.push({ image: photo, caption: photo.caption, widthCm: 11 });
            });
          /* The record itself, or nothing: the data sheet omits the log
           * block entirely when no drilling log was read, as handover.py
           * does. An empty object here made that guard unfalsifiable, so
           * a project with no log still printed a reference, a depth, a
           * method and a status as six em-dash rows. */
          context.log = derived.log;
          context.design = derived.design;
          context.analysis = derived.analysis;
          context.assessment = derived.assessment;
          context.committee = store.get('handover.committee') || [];
          context.handoverDate = store.get('handover.date') || '';
          /* the maintenance section and the data sheet both follow the pump
           * that was actually installed, so the report has to be told which */
          context.pumpType = store.get('handover.pumpType') || '';
          context.tariffNote = store.get('handover.tariffNote') || '';
          /* the works list names a siting survey only if one was interpreted */
          context.interpretations = derived.interpretations;
          context.figures = figures;
          /* the yield's band is worded with the reserve the analysis took */
          context.config = cfg;
          builder = await docx.handoverReport(context);
        }

        var reportBytes = await builder.build();
        if (store.state !== project || changed()) throw new Error('the project changed meanwhile.');

        var filename = S.slug(siteLabel()) + '_' + kind + '_report.docx';
        S.download(filename, reportBytes,
          'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
        recordIssue(builder.record, filename, reportBytes);
        /* what the report predicts goes into the ledger as it is issued */
        if (kind === 'geophysical') recordSurveyPredictions();
        S.toast(savedWords(filename, builder.record), 'ok');
      });
    } catch (e) {
      /* a design that is gone halfway fails in its own words */
      if (madeOf && store.state !== project) {
        S.toast('Could not build the report: another project was opened meanwhile.', 'error');
      } else if (madeOf && changed()) {
        overtaken = true;
      } else {
        S.toast('Could not build the report: ' + e.message, 'error');
        console.error(e);
      }
    } finally {
      charts.usePrintPalette(false);
    }
    if (overtaken) await buildReport(kind, extra, node);
  }

  /* --- the desk study (PLAN.md step 4.4) ------------------------------------
   * The eleventh document, put together before anyone goes to the site, from
   * what the app holds now: the site, the maps, the terrain analysis on show
   * and its plan, the water points the Water points page loaded and the
   * earlier projects the Portfolio page holds, as the Python app's Site maps
   * page builds it. */
  function deskStudyCard() {
    return card('Desk study', [
      el('p.muted', 'The eleventh document, put together before anyone goes to the site: the ' +
        'geology and aquifer class under it, the terrain, its lineament candidates and the ' +
        'survey plan from the terrain analysis above, the water points the Water points page ' +
        'holds, the earlier projects the Portfolio page holds within 5 km, and the odds of a ' +
        'working borehole from the ground alone. Every copy is stamped as a pre-field document.'),
      el('div.btn-row', [
        button('Build the desk study (.docx)', function (event) {
          buildDeskStudy(event.target);
        }),
      ]),
    ]);
  }

  /* The terrain figures the desk study names, drawn again for paper from
   * the analysis on show, without touching the card's own, which are drawn
   * in the page's colours: the relief, the lineament candidates, their rose
   * where there is one, and the plan where it lays a line. */
  async function deskStudyFigures(session) {
    var result = session && session.result, out = {};
    if (!result || !result.desk) return out;
    var opts = { parts: result.parts, summary: result.summary, captions: result.captions,
      site: result.site, figureCredit: session.read.figureCredit, cfg: result.cfg.terrain };
    var lineamentOpts = Object.assign({}, opts, {
      captions: Object.assign({}, result.captions, result.lineamentCaptions), lineaments: result.lineaments,
      axes: { lons: session.read.grid.lons, lats: session.read.grid.lats } });
    var draws = [{ key: 'relief', draw: function () { return charts.terrainRelief(result.display, opts); } },
      { key: 'lineaments', draw: function () { return charts.lineamentMap(result.display, lineamentOpts); } }];
    if (result.lineaments.lineaments.length) {
      draws.push({ key: 'rose', draw: function () { return charts.lineamentRose(result.lineaments, lineamentOpts); } });
    }
    if (result.planGpx) {
      draws.push({ key: 'plan', draw: function () {
        return charts.surveyPlanMap(result.display, Object.assign({}, lineamentOpts, {
          captions: Object.assign({}, lineamentOpts.captions, result.planCaptions), plan: result.plan }));
      } });
    }
    /* one at a time, so that no more than one figure's canvas is held */
    for (var i = 0; i < draws.length; i++) out[draws[i].key] = await charts.toPng(draws[i].draw());
    return out;
  }

  async function buildDeskStudy(node) {
    var host = node ? node.closest('.card') : $('#page-host');
    try {
      await need(REPORT_BUNDLES);
    } catch (e) {
      S.toast('Could not build the desk study: ' + e.message, 'error');
      return;
    }
    charts.usePrintPalette(true);
    try {
      await S.withBusy(host, 'Building the desk study…', async function () {
        var site = store.get('site') || {};
        var session = terrainSession;
        var content = C.deskStudyContent(site, site.community || site.chiefdom || site.district || '',
          siteLatLon(), {
            waterPoints: derived.waterPoints || null,
            searchRadiusM: waterPointsSearchRadius(),
            portfolio: derived.portfolio || null,
            terrain: session.result ? session.result.desk || null : null,
            config: config(),
          });
        var context = { style: config().style, content: content, areaNote: areaNote(),
          areaMaps: await areaFigures(true, waterPointMarks(siteLatLon())),
          figures: await deskStudyFigures(session),
          issue: issueFor('desk_study') };
        var builder = GWT.docx.deskStudyReport(context);
        /* saved first: the builder has no record until it has built the document */
        var deskBytes = await builder.save('Desk_Study.docx');
        recordIssue(builder.record, 'Desk_Study.docx', deskBytes);
        S.toast(savedWords('Desk_Study.docx', builder.record), 'ok');
      });
    } catch (e) {
      S.toast('Could not build the desk study: ' + e.message, 'error');
      console.error(e);
    } finally {
      charts.usePrintPalette(false);
    }
  }

  /* --- verify a document (PLAN.md step 8.1) --------------------------------
   * Whether the toolkit issued a .docx, whether it has changed since, whether
   * it was certifiable or provisional, and which evidence it was issued from
   * (C.verifyDocument), worked out here with no network. It is checked
   * against the issue records of the project open here and of any project
   * files added, either app's; with none, it says it cannot confirm the
   * document was issued. Nothing on the page is saved with the project. */
  var verifySession = { name: '', bytes: null, files: [], typed: '', bundleName: '',
    bundle: /** @type {Uint8Array|null} */ (null) };

  function verifyRecords() {
    var held = heldIssueRecords();
    verifySession.files.forEach(function (file) { held = held.concat(file.records); });
    var records = C.cleanIssueRecords(held);
    /* none held and no file added: nothing was given to check against */
    return records.length || verifySession.files.length ? records : null;
  }

  function verifyResultCard(report) {
    var questions = C.phraseTable('verification.questions');
    var tone = report.verdict === 'verified' ? 'ok' : (report.verdict === 'unconfirmed' ? 'warn' : 'bad');
    var nodes = [el('div.callout.callout-' + tone, [
      el('p', el('strong', report.lines[0])),
      verifySession.name ? el('p.muted', verifySession.name) : null,
    ])];
    ['issued', 'changed', 'readiness', 'evidence'].forEach(function (key) {
      if (!report.answers[key]) return;
      nodes.push(el('h3', questions[key]));
      nodes.push(el('p', report.answers[key]));
    });
    if (report.facts) {
      nodes.push(el('p.muted', report.lines[report.lines.length - 1]));
      if (report.facts.evidence.length) {
        nodes.push(S.table(['Evidence file', 'What it is', 'SHA-256'],
          report.facts.evidence.map(function (f) { return [f.name, f.what, el('code', f.sha256)]; })));
      }
    }
    if (report.code) {
      nodes.push(S.table(['', ' '], [['Document code', report.code],
        ['Hash of its manifest (SHA-256)', el('code', report.sha256)]]));
    }
    return card('What can be said of it', nodes);
  }

  /* what can be said of an evidence bundle (PLAN.md step 8.3), file by file */
  function bundleResultCard(report) {
    var tone = report.verdict === 'verified' ? 'ok' : (report.verdict === 'unconfirmed' ? 'warn' : 'bad');
    var states = C.phraseTable('bundle.file_states'), confirmed = C.phraseTable('bundle.confirmed_words');
    var nodes = [el('div.callout.callout-' + tone, [
      el('p', el('strong', report.lines[0])),
      verifySession.bundleName ? el('p.muted', verifySession.bundleName) : null,
    ])];
    report.lines.slice(1).forEach(function (line) { nodes.push(el('p', line)); });
    if (report.files.length) {
      nodes.push(S.table(['File', 'What it is', 'State', 'What confirms it', 'Listed by'],
        report.files.map(function (f) {
          return [f.path, f.what, states[f.state], confirmed[f.confirmed], f.listed_by.join('; ')];
        })));
    }
    if (report.sha256) nodes.push(el('p.muted', C.phrase('bundle.hash_line', { sha256: report.sha256 })));
    return card('What can be said of the bundle', nodes);
  }

  PAGES.verify = function () {
    var records = verifyRecords();
    var nodes = [pageHead('Verify a document', C.phrase('verification.page_lead'))];
    nodes.push(card('The document', [
      el('p.muted', C.phrase('verification.document_lead')),
      el('div.btn-row', [
        button('Choose a document (.docx)', async function () {
          var file = await S.pickFile('.docx,application/vnd.openxmlformats-officedocument.wordprocessingml.document');
          if (!file) return;
          try {
            verifySession.bytes = new Uint8Array(/** @type {ArrayBuffer} */ (await S.readFile(file)));
            verifySession.name = file.name;
          } catch (e) {
            S.toast('Could not read the file: ' + e.message, 'error');
            return;
          }
          render();
        }),
        verifySession.bytes ? button('Clear', function () {
          verifySession.bytes = null;
          verifySession.name = '';
          render();
        }, { variant: 'ghost' }) : null,
      ]),
    ]));
    if (verifySession.bytes) nodes.push(verifyResultCard(C.verifyDocument(verifySession.bytes, records)));

    nodes.push(card('Verify a bundle', [
      el('p.muted', C.phrase('bundle.verify_lead')),
      el('div.btn-row', [
        button('Choose a bundle (.zip)', async function () {
          var file = await S.pickFile('.zip,application/zip');
          if (!file) return;
          try {
            verifySession.bundle = new Uint8Array(/** @type {ArrayBuffer} */ (await S.readFile(file)));
            verifySession.bundleName = file.name;
          } catch (e) {
            S.toast('Could not read the file: ' + e.message, 'error');
            return;
          }
          render();
        }),
        verifySession.bundle ? button('Clear', function () {
          verifySession.bundle = null;
          verifySession.bundleName = '';
          render();
        }, { variant: 'ghost' }) : null,
      ]),
    ]));
    if (verifySession.bundle) nodes.push(bundleResultCard(C.verifyEvidenceBundle(verifySession.bundle, records)));

    var issued = C.cleanIssueRecords(store.get('issued') || []);
    var readinessWords = C.phraseTable('verification.readiness_words');
    nodes.push(card('Issue records', [
      el('p', records ? C.phrase('verification.page_records', { n: records.length })
        : C.phrase('verification.page_no_records')),
      el('div.btn-row', [
        button('Add project files', async function () {
          var list = await S.pickFile('.json,.gwt,.yaml,.yml', true);
          if (!list || !list.length) return;
          var skipped = 0;
          for (var i = 0; i < list.length; i++) {
            try {
              var text = await S.readFile(list[i], 'text');
              var payload = /\.ya?ml$/i.test(list[i].name) ? S.parseYaml(text) : JSON.parse(text);
              if (!payload || typeof payload !== 'object') throw new Error('not a project file');
              verifySession.files.push({ name: list[i].name, records: C.issueRecordsOf(payload) });
            } catch (e) { skipped += 1; }
          }
          if (skipped) S.toast(skipped + ' ' + S.plural(skipped, 'file') + ' could not be read.', 'warn');
          render();
        }),
        verifySession.files.length ? button('Clear the files', function () {
          verifySession.files = [];
          render();
        }, { variant: 'ghost' }) : null,
      ]),
      verifySession.files.length ? S.table(['Project file', 'Issue records'],
        verifySession.files.map(function (f) { return [f.name, String(f.records.length)]; })) : null,
      el('h3', 'Issued from this project'),
      S.table(['Code', 'Document', 'Issued on', 'Readiness', 'SHA-256'], issued.map(function (r) {
        return [r.code, r.title, r.issued_on, readinessWords[r.readiness], el('code', r.sha256.slice(0, 16) + '…')];
      }), { emptyText: C.phrase('verification.none_issued') }),
    ]));

    var lookup = verifySession.typed ? C.lookupCode(verifySession.typed, records || []) : null;
    nodes.push(card('Look up a code', [
      el('p.muted', C.phrase('verification.lookup_lead')),
      field('Document code', S.textInput(verifySession.typed, function (v) {
        verifySession.typed = String(v).trim();
        render();
      }, { placeholder: '0A1B-2C3D-5' }), ''),
      lookup ? el('div.callout.callout-' + (lookup.records.length ? 'ok' : 'warn'),
        lookup.lines.map(function (line) { return el('p', line); })) : null,
    ]));
    return nodes;
  };

  /* ------------------------------------------------------------------ render */

  /* The pages drawn with the first screen's scripts alone. Every other page
   * draws figures, and reads the map layers for a map or for the chiefdom
   * and district under the site's position that it states, so VIEW_BUNDLES
   * are fetched before one of them is first drawn and not before: the
   * Overview a phone opens on has no use for 760 KB of boundaries. Two
   * pages draw with the document writer's own words, so they need that too:
   * procurement labels its certificate lines with them, and water quality
   * its status column, so the page and the report cannot word a result
   * differently. */
  var FIRST_SCREEN = { overview: true, guided: true, training: true, templates: true,
    extract: true, settings: true, about: true, verify: true };
  var DRAWS_WITH_DOCX = { procurement: true, quality: true };
  /* A page that is a module of its own, fetched with what it draws with: the
   * pumping and VES co-pilots each draw one figure and no map, and the
   * drilling log co-pilot draws none but takes a photograph an interval. */
  var MODULE_PAGES = {
    pumpcopilot: ['charts', 'pumpCopilot'],
    vescopilot: ['charts', 'vesCopilot'],
    drillcopilot: ['imageSlot', 'drillCopilot'],
    /* the page a plate's QR code opens on a phone (PLAN.md step 7.1): a
     * photograph slot and nothing else, so it draws without the maps */
    report: ['imageSlot'],
  };

  function bundlesFor(key) {
    if (MODULE_PAGES[key]) return MODULE_PAGES[key];
    if (FIRST_SCREEN[key]) return [];
    return DRAWS_WITH_DOCX[key] ? REPORT_BUNDLES : VIEW_BUNDLES;
  }

  function pageTitle(key) {
    var title = '';
    NAV_GROUPS.forEach(function (group) {
      group[1].forEach(function (page) { if (page[0] === key) title = page[1]; });
    });
    return title;
  }

  /* Draw the page the store names. The promise is that page drawn: at once,
   * or once the bundles it needs have arrived, with a line saying what it is
   * waiting for in the meantime. */
  function render() {
    var host = $('#page-host');
    var key = Object.prototype.hasOwnProperty.call(PAGES, store.get('nav'))
      ? store.get('nav') : 'overview';
    /* the co-pilot's preview fit is stopped once its page is left */
    if (key !== 'vescopilot' && GWT.vesCopilot) GWT.vesCopilot.leave();
    if (key !== 'drillcopilot' && GWT.drillCopilot) GWT.drillCopilot.leave();
    var wanted = bundlesFor(key);
    if (!hasBundles(wanted)) {
      S.clear(host);
      S.append(host, [
        pageHead(pageTitle(key)),
        S.empty('Loading the maps and figures for this page…'),
      ]);
      renderNav();
      return need(wanted)
        .then(function () {
          /* drawn only if it is still the page asked for */
          if (store.get('nav') === key) return render();
          return null;
        }, function (e) {
          if (store.get('nav') !== key) return;
          S.clear(host);
          S.append(host, [
            pageHead(pageTitle(key)),
            el('div.callout.callout-bad', [
              el('p', el('strong', 'This page could not be loaded.')),
              el('p', e.message),
              el('p', button('Try again', function () { render(); })),
            ]),
          ]);
        });
    }
    bindModules();
    S.clear(host);
    var page = PAGES[key];
    try {
      S.append(host, page());
      showItem(host);
    } catch (e) {
      console.error(e);
      S.append(host, el('div.callout.callout-bad', [
        el('p', el('strong', 'Something went wrong drawing this page.')),
        el('p', e.message),
        el('p', button('Back to the overview', function () { goto('overview'); })),
      ]));
    }
    renderNav();
    return Promise.resolve();
  }

  /* ----------------------------------------------------------- offline / PWA */

  /* Whether the browser has been asked to keep the app on disk. The toolkit is
   * used where the network is a luxury, so this is not a nicety: once the
   * worker is installed the app opens on a drilling site with no signal at
   * all. Registration is best-effort - file:// pages, private windows and
   * browsers without service worker support all fall through silently, and
   * the app works exactly as before in every one of them. */
  function registerServiceWorker() {
    if (!('serviceWorker' in navigator)) return;
    if (location.protocol !== 'https:' && location.hostname !== 'localhost'
      && location.hostname !== '127.0.0.1') return;
    navigator.serviceWorker.register('sw.js').then(function (reg) {
      /* Once it controls the page the app is on disk; say so where the user
       * is deciding whether to trust it in the field. */
      navigator.serviceWorker.addEventListener('controllerchange', refreshInstallCard);
      navigator.serviceWorker.ready.then(function (ready) {
        /* A page that was on its way while the worker took over is not among
         * those it claimed, and has to ask (sw.js). */
        if (!offlineReady() && ready.active) ready.active.postMessage('claim');
      });
      reg.addEventListener('updatefound', function () {
        var incoming = reg.installing;
        if (!incoming) return;
        incoming.addEventListener('statechange', function () {
          /* "installed" with a controller already present means this is an
           * update, not a first install - say so rather than reloading, which
           * would throw away anything typed and not yet recomputed. */
          if (incoming.state === 'installed' && navigator.serviceWorker.controller) {
            S.toast('A newer version has been downloaded. It will be used the ' +
              'next time you open the app.', 'ok', 9000);
          }
        });
      });
    }).catch(function (e) {
      console.warn('Offline support unavailable:', e && e.message);
    });
  }

  /* Chromium hands over its install prompt exactly once and only if the page
   * refuses the default one, so it is stashed here and spent from the
   * Overview page's button. */
  var installPrompt = null;

  /* The card lives on the Overview page, and these events arrive whenever the
   * browser feels like it - including while a form is being filled in
   * elsewhere. Redraw only the page that shows the card, so nothing a user
   * has half-typed is thrown away to announce something they can see later. */
  function refreshInstallCard() {
    if (store.get('nav', 'overview') === 'overview') render();
  }

  function watchInstallPrompt() {
    global.addEventListener('beforeinstallprompt', function (event) {
      event.preventDefault();
      installPrompt = event;
      refreshInstallCard();
    });
    global.addEventListener('appinstalled', function () {
      installPrompt = null;
      S.toast('Installed. The toolkit now opens without a network.', 'ok');
      refreshInstallCard();
    });
  }

  function offlineReady() {
    return typeof navigator !== 'undefined' && 'serviceWorker' in navigator
      && !!navigator.serviceWorker.controller;
  }

  function installCard() {
    var ready = offlineReady();
    if (!installPrompt && !ready) return null;
    return card('Field use without a network', [
      ready ? el('div.callout.callout-ok', [
        el('p', el('strong', 'This app is saved on the device')),
        el('p', 'It will open and work with no network at all. Sample ' +
          'projects, the standards tables and every calculation are already ' +
          'here; only the live water point lookup needs a connection.'),
      ]) : null,
      installPrompt ? el('p', 'Install the toolkit on this device and it opens ' +
        'like any other application — full screen, no address bar. Everything ' +
        'still runs on the device; nothing is uploaded.') : null,
      installPrompt ? button('Install', function () {
        var prompt = installPrompt;
        installPrompt = null;
        prompt.prompt();
        prompt.userChoice.then(function (choice) {
          if (choice && choice.outcome !== 'accepted') refreshInstallCard();
        });
      }) : null,
    ].filter(Boolean));
  }

  /* -------------------------------------------------------------------- boot */

  /* The saved session, made the working one. Resolves to where it came
   * from (see store.restore) and whether it carried an API key. */
  async function adoptSaved() {
    var from = await store.restore();
    var strandedKey = '';
    if (from) {
      /* a mirrored session may predate a field being added */
      var merged = Object.assign(blankState(), { hole: null }, store.state);
      /* An earlier build wrote the key into localStorage with the rest of the
       * session. Without this sweep it would be re-hydrated forever. */
      if (merged.extraction && merged.extraction.apiKey) {
        strandedKey = merged.extraction.apiKey;
        delete merged.extraction.apiKey;
      }
      store.replace(migrateLoadedState(merged));
    }
    return { from: from, strandedKey: strandedKey };
  }

  /* This tab takes the saving over from another one, and opens what that
   * one saved: what it holds itself is at best what the other tab had when
   * this one opened. */
  async function continueHere() {
    try {
      await storage.takeOver();
    } catch (e) {
      S.toast('This tab could not take the saving over: ' + e.message, 'error');
      return;
    }
    stopInversionsForNewProject();
    forgetTerrain();
    var adopted = await adoptSaved();
    if (!adopted.from) store.replace(blankState());
    inversionsStopped = false;
    await store.persist();
    applyTheme();
    await recompute();
    renderChrome();
    render();
    await inversionsSettled();
  }

  async function init() {
    restoreApiKey();
    var adopted = await adoptSaved();
    var strandedKey = adopted.strandedKey;
    if (adopted.from === 'localStorage') {
      /* An earlier build's session, moved into IndexedDB here. The old key
       * goes only once the new copy has been read back as this session; a
       * move that fails leaves it where it was, and the banner says the
       * copy is no longer being updated. */
      if (await store.persist()) await storage.retireLegacy(store.state);
    } else {
      /* Nothing changed, so nothing much is written - but a browser that
       * will not store anything, or a tab that is not the one saving, is
       * found out now, before anything is typed into it. */
      store.persist();
    }
    /* An address that names a page wins over the page the session was left
     * on: it is what the user followed to get here. */
    var start = routeFrom(global.location.hash);
    if (start.key) {
      store.set('nav', start.key);
      route.item = start.item;
      route.focused = !start.item;
    }
    applyTheme();
    renderChrome();
    render();
    /* the first step of the history names its page too, so back returns to
     * it; replaced, since it is the same step */
    if (!start.key || start.unknown) {
      var shown = store.get('nav');
      global.location.replace(hashFor(
        Object.prototype.hasOwnProperty.call(PAGES, shown) ? shown : 'overview', route.item));
    }
    global.addEventListener('hashchange', followAddress);
    /* The last change before the tab is put away or closed is written now
     * rather than after the autosave's 400 ms, which the page may not live
     * to see: a phone freezes a hidden tab, and may then discard it. Hidden
     * is the dependable moment, since the page still runs to finish the
     * write; on pagehide it is a best effort, as IndexedDB, unlike
     * localStorage, does not write synchronously. */
    global.addEventListener('pagehide', function () { store.flush(); });
    document.addEventListener('visibilitychange', function () {
      if (document.visibilityState === 'hidden') store.flush();
    });
    if (strandedKey) {
      /* It sat unencrypted on disk, so removing it is not enough: it has to
       * be treated as disclosed and rotated. */
      S.toast('An API key was found in this browser\'s long-term storage and ' +
        'has been removed. Enter it again if you need it, and rotate it at ' +
        'console.anthropic.com — it was stored unencrypted.', 'warn', 20000);
    }
    registerServiceWorker();
    watchInstallPrompt();

    watchNavToggle();

    if (Object.keys(store.get('sources') || {}).length) {
      /* the mirrored session carries its inversion cache, so a reload
       * inverts nothing that was inverted before it */
      await S.withBusy($('#page-host'), 'Restoring your session…', recompute);
      render();
      await inversionsSettled();
    }
  }

  GWT.app = {
    init: init, store: store, derived: derived, goto: goto, render: render,
    recompute: recompute, runInversions: runInversions, config: config,
    inversionsSettled: inversionsSettled, loadProject: loadProject,
    reanalyseTest: reanalyseTest, cancelWork: cancelWork, working: working,
    blankState: blankState, PAGES: PAGES, buildReport: buildReport, buildDeskStudy: buildDeskStudy,
    buildCalibration: buildCalibration, buildScorecards: buildScorecards, currentWorks: currentWorks,
    siteLatLon: siteLatLon, utmToLatLon: utmToLatLon,
    templates: TEMPLATE_SPECS, recomputeState: recomputeState,
    loadSample: loadSample, uploadZone: uploadZone,
    projectPayload: projectPayload, projectSummary: projectSummary,
    summaryFromProjectFile: summaryFromProjectFile,
    commitSpineScreens: commitSpineScreens, spineDecide: spineDecide,
    lookUpWaterPoints: lookUpWaterPoints, parseLatLon: parseLatLon,
    waterPointsSearchRadius: waterPointsSearchRadius, waterPointsSearched: waterPointsSearched,
    signOffFor: signOffFor, offlineReady: offlineReady,
    projectState: projectState, reportReadiness: reportReadiness,
    getApiKey: getApiKey, setApiKey: setApiKey, forgetApiKey: forgetApiKey,
    renderAutosaveBanner: renderAutosaveBanner,
    storage: storage, continueHere: continueHere,
    hashFor: hashFor, routeFrom: routeFrom,
    sampleRanges: sampleRanges, rangeFor: rangeFor, surveyOdds: surveyOdds,
    costSpreads: costSpreads, surveyMeasurements: surveyMeasurements,
    /* documents issued and verified (PLAN.md step 8.1) */
    issueFor: issueFor, recordIssue: recordIssue, verifySession: verifySession,
    /* the evidence bundle (PLAN.md step 8.3) */
    bundleSession: bundleSession, bundleDocuments: bundleDocuments, evidenceBundle: evidenceBundle,
    communitySheetPicture: communitySheetPicture,
    /* the Topography and terrain card's files, read and analysis */
    terrainSession: function () { return terrainSession; },
  };

  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
}(typeof window !== 'undefined' ? window : globalThis));
