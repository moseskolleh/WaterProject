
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
