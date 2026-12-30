/* Signed statements in the browser engine (PLAN.md step 8.2).
 *
 * The rules of a statement's text, of a members' file and of who stands
 * where are held to the Python engine by parity.mjs, case by case. What
 * only a browser can show is here: that a signature made by Web Crypto, the
 * way the app will make one, is one the engine's own written-out check
 * accepts, and that the same check refuses whatever Web Crypto refuses.
 * Web Crypto is also put to the signatures built to reach the lines no
 * ordinary signature reaches (fixtures/signing_special.json) and to Project
 * Wycheproof's set for this curve (fixtures/wycheproof/), beside the engine;
 * and the writers are handed the things only JavaScript can hand them: a
 * list with a gap, a value that answers differently the second time.
 *
 * It also keeps fixtures/signing_webcrypto.json: statements signed here,
 * once, by keys that were then thrown away. A signature is different every
 * time one is made, so the file is written on request and committed, and
 * both engines are held to reading it the same way (tests/test_signing.py
 * and the parity suite read the same file).
 *
 *     node tests/webapp/signing.mjs                   # check
 *     node tests/webapp/signing.mjs --write-fixtures   # make the file anew
 *
 * Every name in it is made up.
 */
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { withPage } from './harness.mjs';

const WRITE = process.argv.includes('--write-fixtures');
const FIXTURES = new URL('./fixtures/', import.meta.url);
const FIXTURE = new URL('signing_webcrypto.json', FIXTURES);
const SPECIAL = JSON.parse(await readFile(new URL('signing_special.json', FIXTURES), 'utf8'));
const WYCHEPROOF = JSON.parse(await readFile(
  new URL('wycheproof/ecdsa_secp256r1_sha256_p1363_test.json', FIXTURES), 'utf8'));
const CORE = new URL('../../docs/js/gwt-core.js', import.meta.url);

const results = [];
function check(name, ok, detail) {
  results.push({ name, ok });
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || !detail ? '' : '\n     ' + detail}`);
}

/* In the page: a key pair made as the app makes one, and a statement signed
 * with it. Defined as text so that it can be put into more than one page. */
const IN_PAGE = `
  window.signingKit = (function () {
    var C = window.GWT.core;
    function hex(buffer) {
      return Array.from(new Uint8Array(buffer)).map(function (b) {
        return (b < 16 ? '0' : '') + b.toString(16);
      }).join('');
    }
    async function makeKey() {
      var pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true,
        ['sign', 'verify']);
      return { pair: pair, key: hex(await crypto.subtle.exportKey('raw', pair.publicKey)) };
    }
    async function signBytes(pair, bytes) {
      return hex(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, pair.privateKey, bytes));
    }
    /* the statement with the key's identifier in it, signed: the file's text */
    async function signed(made, statement) {
      var full = Object.assign({}, statement, { key: C.keyId(made.key) });
      var text = C.statementText(full);
      return C.signedText(full, made.key, await signBytes(made.pair, new TextEncoder().encode(text)));
    }
    function bytes(text) {
      return new Uint8Array((text.match(/../g) || []).map(function (h) { return parseInt(h, 16); }));
    }
    /* what Web Crypto itself says of a key, a message and a signature: true,
     * false, or 'not a key' where it will not take the key at all */
    async function theirs(key, message, signature) {
      var imported;
      try {
        imported = await crypto.subtle.importKey('raw', bytes(key),
          { name: 'ECDSA', namedCurve: 'P-256' }, false, ['verify']);
      } catch (err) {
        return 'not a key';
      }
      return crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, imported, bytes(signature),
        message);
    }
    return { hex: hex, makeKey: makeKey, signBytes: signBytes, signed: signed, bytes: bytes,
      theirs: theirs };
  }());
`;

/* A sign-off and an override as the app will word them, with letters
 * outside ASCII, a figure with a superscript and a reason with a quotation
 * mark and a line break in it: whatever a person may type. */
const SIGN_OFF = {
  says: 'sign-off', project: 'P-7Q2M-EXAMPLE', community: 'Example Village (Zɛdo)',
  borehole: 'EX-01', stage: 'costing', status: 'overridden', value: 'US$ 9,500',
  recommended: 'US$ 10,135', reason: 'The client fixed the price at tender: "9,500".\nSee the letter.',
  figures: { price: 'US$ 10,135', direct_cost: 'US$ 7,238', margin: '20 %', depth: '62 m',
    yield: '0.39 m³/h' },
  sheets: ['3f0a9c0e5d1b7a2244e1c5a90f6b7d8812ab34cd56ef7890a1b2c3d4e5f60718',
    '9e107d9d372bb6826bd81d3542a419d6c0ffee00112233445566778899aabbcc'],
  count: 3, name: 'A. Example', role: 'hydrogeologist', at: '2026-11-21 09:30',
};
const OVERRIDE = {
  says: 'override', project: 'P-7Q2M-EXAMPLE', community: 'Example Village (Zɛdo)',
  borehole: 'EX-01', report: 'completion', requirement: 'water_quality',
  finding: 'No water quality result is loaded.', reason: 'The laboratory result is due on Friday.',
  sheets: [], name: 'B. Sample', role: '', at: '2026-11-21 10:05',
};

await withPage(async (page, base, consoleErrors) => {
  await page.goto(base + '/__engine.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.GWT && window.GWT.core);
  await page.addScriptTag({ content: IN_PAGE });

  const where = await page.evaluate(() => ({
    secure: window.isSecureContext, subtle: !!(window.crypto && window.crypto.subtle),
    can: window.GWT.core.canCheckSignatures(),
  }));
  check('signing: the test page is a secure context with Web Crypto, and the engine can check signatures',
    where.secure && where.subtle && where.can, JSON.stringify(where));

  /* --- Web Crypto signs, the engine checks ------------------------------ */
  const agree = await page.evaluate(async () => {
    const C = window.GWT.core, kit = window.signingKit;
    let good = 0, refused = 0, other = 0, disagreed = 0;
    for (let i = 0; i < 24; i += 1) {
      const made = await kit.makeKey(), stranger = await kit.makeKey();
      const bytes = crypto.getRandomValues(new Uint8Array(1 + 37 * i));
      const signature = await kit.signBytes(made.pair, bytes);
      const changed = bytes.slice();
      changed[changed.length - 1] ^= 1;
      const flipped = signature.slice(0, -1) + (signature.slice(-1) === '0' ? '1' : '0');
      /* what the engine says, and what Web Crypto itself says of the same */
      const cases = [[made.key, bytes, signature, true], [made.key, changed, signature, false],
        [made.key, bytes, flipped, false], [stranger.key, bytes, signature, false]];
      for (const [key, message, sig, want] of cases) {
        const mine = C.verifyP256(key, message, sig);
        const theirs = await kit.theirs(key, message, sig);
        if (mine !== theirs) disagreed += 1;
        if (mine === true && want) good += 1;
        else if (mine === false && !want) refused += 1;
        else other += 1;
      }
    }
    return { good, refused, other, disagreed };
  });
  check('signing: every signature Web Crypto makes is one the engine accepts, and it refuses what Web Crypto refuses',
    agree.good === 24 && agree.refused === 72 && agree.other === 0 && agree.disagreed === 0,
    JSON.stringify(agree));

  /* --- the lines no ordinary signature reaches --------------------------- */
  const special = await page.evaluate(async (held) => {
    const C = window.GWT.core, kit = window.signingKit;
    const out = [];
    for (const one of held.cases) {
      const message = new TextEncoder().encode(one.message);
      out.push({ name: one.name, holds: one.holds, mine: C.verifyP256(one.key, message, one.signature),
        theirs: await kit.theirs(one.key, message, one.signature), isKey: C.isKey(one.key) });
    }
    const keys = [];
    for (const one of held.keys) {
      keys.push({ name: one.name, want: one.is_key, mine: C.isKey(one.key), id: C.keyId(one.key),
        theirs: await kit.theirs(one.key, new Uint8Array(1), '0'.repeat(127) + '1') });
    }
    return { cases: out, keys };
  }, SPECIAL);
  check('signing: each signature built to reach one line of the check comes to what it was built for',
    special.cases.length === 11 && special.cases.every((r) => r.mine === r.holds),
    JSON.stringify(special.cases.filter((r) => r.mine !== r.holds)));
  /* Web Crypto takes no key that is not a point of the curve, and none spelt
   * with a coordinate past the field: where the engine says "not a key", so
   * does it */
  check('signing: and Web Crypto says the same of every one of them, and of what is not a key',
    special.cases.every((r) => (r.isKey ? r.theirs === r.holds : r.theirs === 'not a key')) &&
    special.cases.filter((r) => !r.isKey).map((r) => r.name).join() ===
      'not_on_the_curve,y_plus_the_field' &&
    special.keys.every((r) => r.mine === r.want && (r.id !== '') === r.want &&
      (r.theirs === 'not a key') === !r.want) && special.keys.length === 2,
    JSON.stringify(special));

  const wycheproof = await page.evaluate(async (groups) => {
    const C = window.GWT.core, kit = window.signingKit;
    const wrong = [], apart = [];
    let valid = 0, invalid = 0;
    for (const group of groups) {
      for (const test of group.tests) {
        const message = kit.bytes(test.msg);
        const mine = C.verifyP256(group.key, message, test.sig);
        if (mine !== (test.result === 'valid')) wrong.push(test.tcId);
        /* a signature of the wrong length is nothing Web Crypto reads; the
         * engine refuses it, which is all there is to compare */
        const theirs = test.sig.length === 128 ? await kit.theirs(group.key, message, test.sig) : false;
        if (theirs !== mine) apart.push(test.tcId);
        if (mine) valid += 1; else invalid += 1;
      }
    }
    return { wrong, apart, valid, invalid };
  }, WYCHEPROOF.testGroups.map((group) => ({ key: group.publicKey.uncompressed,
    tests: group.tests.map(({ tcId, msg, sig, result }) => ({ tcId, msg, sig, result })) })));
  check('signing: Project Wycheproof\'s 262 signatures for this curve are each taken or refused as its file says',
    WYCHEPROOF.numberOfTests === 262 && wycheproof.valid === 173 && wycheproof.invalid === 89 &&
    wycheproof.wrong.length === 0, JSON.stringify(wycheproof));
  check('signing: and Web Crypto agrees with the engine on every one of them',
    wycheproof.apart.length === 0, JSON.stringify(wycheproof.apart));

  /* --- what only JavaScript can hand a writer ----------------------------- */
  const odd = await page.evaluate(() => {
    const C = window.GWT.core;
    /* each is a statement's value that is checked one way and could be
     * written another: the writer either refuses it, or writes a text its
     * own reader reads back as exactly what was written */
    const gap = ['a', 'b', 'c'];
    delete gap[1];
    const own = ['a'];
    own.toJSON = () => 'not the list';
    let asked = 0;
    const twice = { says: 'x' };
    Object.defineProperty(twice, 'reason', { enumerable: true,
      get() { asked += 1; return asked === 1 ? 'agreed' : { toJSON: () => 5 }; } });
    class Kind { constructor() { this.says = 'x'; } toJSON() { return { says: 'another' }; } }
    const hidden = { says: 'x' };
    Object.defineProperty(hidden, 'toJSON', { enumerable: false, value: () => ({ says: 'another' }) });
    const values = {
      gap: { says: 'x', list: gap },
      list_with_its_own_writing: { says: 'x', list: own },
      answers_twice: twice,
      a_date: { says: 'x', when: new Date(0) },
      a_kind_of_its_own: new Kind(),
      named_of_a_kind: { says: 'x', figures: new Kind() },
      a_map: { says: 'x', figures: new Map([['a', 'b']]) },
      hidden_writing: hidden,
      text_object: { says: 'x', t: new String('a') },
      number_object: { says: 'x', n: new Number(3) },
      minus_nought: { says: 'x', n: -0 },
      not_a_number: { says: 'x', n: NaN },
      endless: { says: 'x', n: Infinity },
      a_big_one: { says: 'x', n: BigInt(3) },
      undefined_value: { says: 'x', n: undefined },
      a_function: { says: 'x', n: () => 3 },
      a_symbol_name: { says: 'x', [Symbol('s')]: 'hidden' },
      no_kind: Object.assign(Object.create(null), { says: 'x', stage: 'design' }),
      plain: { says: 'x', list: ['a'], figures: { depth: '62 m' }, n: 3 },
    };
    const out = {};
    for (const [name, value] of Object.entries(values)) {
      let text = null;
      try { text = C.statementText(value); } catch (err) { text = null; }
      out[name] = text === null ? 'refused'
        : (C.readStatement(text) !== null && C.statementText(C.readStatement(text)) === text
          ? text : 'WRITTEN AND NOT READ BACK: ' + text);
    }
    /* the same for a members' file */
    const key = '04' + '6b17d1f2e12c4247f8bce6e563a440f277037d812deb33a0f4a13945d898c296' +
      '4fe342e2fe1a7f9b8ee7eb4a7c0f9e162bce33576b315ececbb6406837bf51f5';
    const member = { name: 'A. Example', role: '', key, valid_from: '', valid_to: '', withdrawn: '' };
    const list = (members) => ({ format: C.MEMBERS_FORMAT, version: 1,
      organisation: 'Example Water Programme', issued_on: '2026-11-21', members });
    const sparse = [member, Object.assign({}, member)];
    delete sparse[0];
    const kinded = Object.assign(Object.create({ toJSON: () => ({ name: 'B. Sample' }) }), member);
    let seen = 0;
    const shifty = Object.assign({}, member);
    Object.defineProperty(shifty, 'name', { enumerable: true,
      get() { seen += 1; return seen === 1 ? 'A. Example' : 'B. Sample\nlisted'; } });
    const files = { sparse: list(sparse), kinded: list([kinded]), shifty: list([shifty]),
      a_set: list(new Set([member])), plain: list([member]) };
    const members = {};
    for (const [name, value] of Object.entries(files)) {
      let text = null;
      try { text = C.membersText(value); } catch (err) { text = null; }
      members[name] = text === null ? 'refused'
        : (C.readMembers(text) !== null ? text : 'WRITTEN AND NOT READ BACK: ' + text);
    }
    return { out, members, code: C.membersCode(members.plain) };
  });
  const refused = ['gap', 'a_date', 'a_kind_of_its_own',
    'named_of_a_kind', 'a_map', 'text_object', 'number_object', 'not_a_number', 'endless',
    'a_big_one', 'undefined_value', 'a_function'];
  check('signing: a value checked one way and written another is refused, or written as it was checked',
    refused.every((name) => odd.out[name] === 'refused') &&
    /* asked once, and what it answered then is what is written */
    odd.out.answers_twice === '{\n  "says": "x",\n  "reason": "agreed"\n}\n' &&
    odd.out.hidden_writing === '{\n  "says": "x"\n}\n' &&
    /* a list is written as its entries, whatever it says of itself */
    odd.out.list_with_its_own_writing === '{\n  "says": "x",\n  "list": [\n    "a"\n  ]\n}\n' &&
    odd.out.minus_nought === '{\n  "says": "x",\n  "n": 0\n}\n' &&
    odd.out.a_symbol_name === '{\n  "says": "x"\n}\n' &&
    odd.out.no_kind === '{\n  "says": "x",\n  "stage": "design"\n}\n' &&
    odd.out.plain.includes('"depth": "62 m"') &&
    Object.keys(odd.out).length === refused.length + 7,
    JSON.stringify(odd.out));
  check('signing: and the same of a members\' file, whose code is ten groups of four',
    odd.members.sparse === 'refused' && odd.members.kinded === 'refused' &&
    odd.members.a_set === 'refused' &&
    odd.members.shifty.includes('"name": "A. Example"') && !odd.members.shifty.includes('B. Sample') &&
    odd.members.plain.includes('"name": "A. Example"') &&
    /^([0-9A-F]{4}-){9}[0-9A-F]{4}$/.test(odd.code),
    JSON.stringify(odd.members) + ' ' + odd.code);

  /* --- a statement, signed and checked ---------------------------------- */
  const made = await page.evaluate(async ([signOff, override]) => {
    const C = window.GWT.core, kit = window.signingKit;
    const a = await kit.makeKey(), b = await kit.makeKey(), c = await kit.makeKey();
    const first = await kit.signed(a, signOff), second = await kit.signed(b, override);
    const third = await kit.signed(c, Object.assign({}, override, { name: 'C. Specimen',
      at: '2027-03-02 08:00' }));
    const members = C.membersText({
      format: C.MEMBERS_FORMAT, version: 1, organisation: 'Example Water Programme',
      issued_on: '2026-11-21',
      members: [
        { name: 'A. Example', role: 'hydrogeologist', key: a.key, valid_from: '', valid_to: '', withdrawn: '' },
        { name: 'B. Sample', role: '', key: b.key, valid_from: '', valid_to: '', withdrawn: '2026-12-01' },
        { name: 'C. Specimen', role: 'supervisor', key: c.key, valid_from: '2026-01-01',
          valid_to: '2026-12-31', withdrawn: '' },
      ],
    });
    /* a statement that names another's key, under a signature that is good
     * for its text: the key it names did not sign it */
    const borrowed = Object.assign({}, signOff, { key: C.keyId(b.key) });
    const borrowedText = C.statementText(borrowed);
    const misnamed = C.signedText(borrowed, a.key,
      await kit.signBytes(a.pair, new TextEncoder().encode(borrowedText)));
    return { signed: [first, second, third], members, misnamed };
  }, [SIGN_OFF, OVERRIDE]);

  const read = (texts, members) => page.evaluate(([list, file]) => list.map((text) => {
    const said = window.GWT.core.checkSigned(text, file);
    return { verdict: said.verdict, standing: said.standing, code: said.code,
      name: said.member ? said.member.name : '', lines: said.lines };
  }), [texts, members]);

  const fresh = await read(made.signed, made.members);
  check('signing: a statement signed in the browser holds, and its signer is placed by the members\' file',
    fresh.map((r) => r.verdict).join() === 'holds,holds,holds' &&
    fresh.map((r) => r.standing).join() === 'listed,withdrawn,out_of_dates' &&
    fresh.map((r) => r.name).join() === 'A. Example,B. Sample,C. Specimen' &&
    fresh[0].lines.some((line) => line.includes('Example Water Programme')) &&
    fresh[0].lines.some((line) => line.includes('is a claim')),
    JSON.stringify(fresh));

  const alone = await read(made.signed, null);
  check('signing: with no members\' file the signature still holds and the signer is not placed',
    alone.every((r) => r.verdict === 'holds' && r.standing === 'not_checked' && !r.name),
    JSON.stringify(alone));

  /* one character of the statement changed, in the file as kept */
  const tampered = made.signed.map((text) => text.replace('EX-01', 'EX-02'));
  const spoiled = await read([...tampered, made.misnamed], made.members);
  check('signing: a statement changed after signing, or naming a key that did not sign it, does not hold',
    tampered.every((text, i) => text !== made.signed[i]) &&
    spoiled.every((r) => r.verdict === 'does_not_hold' && r.standing === 'not_checked'),
    JSON.stringify(spoiled));

  /* --- the committed fixture --------------------------------------------- */
  if (WRITE) {
    const fixture = {
      about: 'Statements signed by Web Crypto in tests/webapp/signing.mjs, by keys that were ' +
        'then thrown away. Every name is made up. Rewritten only by: node ' +
        'tests/webapp/signing.mjs --write-fixtures',
      signed: made.signed, members: made.members, misnamed: made.misnamed,
      expect: fresh.map((r) => ({ verdict: r.verdict, standing: r.standing, name: r.name })),
    };
    await mkdir(FIXTURES, { recursive: true });
    await writeFile(FIXTURE, JSON.stringify(fixture, null, 1) + '\n');
    console.log('wrote ' + FIXTURE.pathname);
  } else {
    const fixture = JSON.parse(await readFile(FIXTURE, 'utf8'));
    const kept = await read(fixture.signed, fixture.members);
    check('signing: the statements committed in fixtures/signing_webcrypto.json still read as they did',
      JSON.stringify(kept.map((r) => ({ verdict: r.verdict, standing: r.standing, name: r.name }))) ===
        JSON.stringify(fixture.expect) && fixture.signed.length === 3,
      'run: node tests/webapp/signing.mjs --write-fixtures\n     ' + JSON.stringify(kept));
    const keptBad = await read([...fixture.signed.map((t) => t.replace('EX-01', 'EX-02')),
      fixture.misnamed], fixture.members);
    check('signing: and each of them, changed, does not hold',
      keptBad.every((r) => r.verdict === 'does_not_hold'), JSON.stringify(keptBad));
  }

  check('no console errors', consoleErrors.length === 0, consoleErrors.join('\n'));
});

/* --- a browser with no whole numbers long enough -------------------------- */
/* The check is arithmetic on 256-bit numbers. A browser too old to have them
 * must still load the engine, and say that it cannot check a signature,
 * rather than refuse to start: so the engine may not write one as a literal
 * (123n), which such a browser cannot even read. */
/* (looked for in the code, not in what the code says of itself) */
const core = (await readFile(CORE, 'utf8')).replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
const literals = core.match(/(?<![\w$.'"])\d[\d_]*n\b/g) || [];
check('signing: the engine writes no BigInt literal, which an old browser could not load',
  literals.length === 0, literals.slice(0, 5).join(' '));

await withPage(async (page, base, consoleErrors) => {
  await page.addInitScript(() => { delete window.BigInt; window.BigInt = undefined; });
  await page.goto(base + '/__engine.html', { waitUntil: 'load' });
  await page.waitForFunction(() => window.GWT && window.GWT.core);
  const fixture = WRITE ? null : JSON.parse(await readFile(FIXTURE, 'utf8'));
  const old = await page.evaluate((text) => {
    const C = window.GWT.core;
    const said = text ? C.checkSigned(text) : null;
    return { has: typeof BigInt, can: C.canCheckSignatures(),
      raw: C.verifyP256('04' + 'a'.repeat(128), 'x', 'b'.repeat(128)),
      verdict: said ? said.verdict : 'cannot_check', lines: said ? said.lines : ['too old'],
      /* reading a statement needs no arithmetic and still works; whether a
       * key is a point of the curve does, so here a key is known by its
       * digits alone, which the engine says of itself */
      reads: text ? C.readSigned(text) !== null : true,
      shape: [C.isKey('04' + 'a'.repeat(128)), C.isKey('04' + 'a'.repeat(126)), C.isKey(7)] };
  }, fixture ? fixture.signed[0] : null);
  check('signing: with no BigInt the engine still loads, reads a statement and says it cannot check it',
    old.has === 'undefined' && old.can === false && old.raw === null &&
    old.verdict === 'cannot_check' && old.reads && /too old/.test(old.lines[0]) &&
    old.shape.join() === 'true,false,false',
    JSON.stringify(old));
  check('no console errors without BigInt', consoleErrors.length === 0, consoleErrors.join('\n'));
});

const failed = results.filter((r) => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} signing checks passed`);
process.exit(failed.length ? 1 : 0);
