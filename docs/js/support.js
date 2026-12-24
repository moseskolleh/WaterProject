/* support.js - shared runtime for the Groundwater Toolkit web app.
 *
 * Everything the app needs that is not groundwater science: DOM building,
 * number parsing that copes with how field sheets are actually written,
 * ZIP reading and writing (so .xlsx uploads and .docx downloads work with no
 * server and no third party library), CSV handling, the project store and the
 * small set of UI primitives the pages are assembled from.
 *
 * Loaded as a classic script so the app also runs from a file:// copy on a
 * laptop with no connection. Everything hangs off window.GWT.
 */
(function (global) {
  'use strict';

  /** @type {GWTNamespace} */
  var GWT = global.GWT || (global.GWT = {});
  var S = GWT.support = {};

  /* ---------------------------------------------------------------- DOM */

  function $(sel, root) { return (root || document).querySelector(sel); }
  function $$(sel, root) {
    return Array.prototype.slice.call((root || document).querySelectorAll(sel));
  }

  /* el('div.card', {id: 'x'}, [child, 'text']) */
  function el(spec, attrs, children) {
    var m = /^([a-zA-Z0-9-]+)?((?:[.#][^.#]+)*)$/.exec(spec);
    if (!m) throw new Error('bad element spec: ' + spec);
    var node = document.createElement(m[1] || 'div');
    var rest = m[2] || '';
    var parts = rest.match(/[.#][^.#]+/g) || [];
    parts.forEach(function (p) {
      if (p.charAt(0) === '#') node.id = p.slice(1);
      else node.classList.add(p.slice(1));
    });
    if (attrs && (typeof attrs !== 'object' || Array.isArray(attrs) ||
                  attrs instanceof Node)) {
      children = attrs; attrs = null;
    }
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'style' && typeof v === 'object') {
          Object.keys(v).forEach(function (p) { node.style[p] = v[p]; });
        } else if (k === 'dataset') {
          Object.keys(v).forEach(function (p) { node.dataset[p] = v[p]; });
        } else if (k.slice(0, 2) === 'on' && typeof v === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), v);
        } else if (k === 'html') {
          node.innerHTML = v;
        } else if (k === 'text') {
          node.textContent = v;
        } else if (k in node && k !== 'list' && k !== 'form' && k !== 'type') {
          try { node[k] = v; } catch (e) { node.setAttribute(k, v); }
        } else {
          node.setAttribute(k, v === true ? '' : v);
        }
      });
    }
    append(node, children);
    return node;
  }

  function append(node, children) {
    if (children === null || children === undefined || children === false) return node;
    if (Array.isArray(children)) {
      children.forEach(function (c) { append(node, c); });
      return node;
    }
    if (children instanceof Node) { node.appendChild(children); return node; }
    node.appendChild(document.createTextNode(String(children)));
    return node;
  }

  function clear(node) {
    while (node && node.firstChild) node.removeChild(node.firstChild);
    return node;
  }

  /* SVG sibling of el(), for the chart module. The lettering of a drawing is
   * asked for at its true width at whatever size it is shown. A browser that
   * fits its letters to whole pixels sets the small ones up to a tenth wider,
   * which ran a name into what the drawing had laid out clear of it. */
  var SVG_NS = 'http://www.w3.org/2000/svg';
  function svgEl(tag, attrs, children) {
    var node = document.createElementNS(SVG_NS, tag);
    if (tag === 'svg') node.setAttribute('text-rendering', 'geometricPrecision');
    if (attrs) {
      Object.keys(attrs).forEach(function (k) {
        var v = attrs[k];
        if (v === null || v === undefined || v === false) return;
        if (k === 'text') { node.textContent = v; return; }
        if (k.slice(0, 2) === 'on' && typeof v === 'function') {
          node.addEventListener(k.slice(2).toLowerCase(), v); return;
        }
        node.setAttribute(k, v);
      });
    }
    append(node, children);
    return node;
  }

  /* ----------------------------------------------------------- numbers */

  /* Field sheets carry numbers as they were written by hand: leading zeros
   * ("078.7", GPS "0708958"), thousands separators, stray units, a lone dash
   * for "not recorded", parentheses for negatives. None of that should be
   * allowed to poison a reading. Returns null when there is no number. */
  function parseNum(value) {
    if (value === null || value === undefined) return null;
    if (typeof value === 'number') return isFinite(value) ? value : null;
    if (typeof value === 'boolean') return null;
    var s = String(value).trim();
    if (!s) return null;
    if (/^[-‐-―−.\s]*$/.test(s)) return null;   // "-", "--", "."
    if (/^(n\/?a|nil|none|nd|n\.d\.?|not\s+recorded|pending|\?)$/i.test(s)) return null;
    var negative = false;
    if (/^\(.*\)$/.test(s)) { negative = true; s = s.slice(1, -1); }
    s = s.replace(/[−‐-―]/g, '-');              // unicode minus/dashes
    s = s.replace(/[\s ']/g, '');                          // spaces, apostrophes
    /* Strip a trailing unit or annotation but keep exponents: 12.5m, 3.4 mg/l */
    s = s.replace(/^([+-]?[0-9.,]+(?:[eE][+-]?[0-9]+)?).*$/, '$1');
    /* 1,234.5 -> 1234.5 ; 1.234,5 -> 1234.5 ; 1,5 -> 1.5 */
    if (s.indexOf(',') >= 0 && s.indexOf('.') >= 0) {
      if (s.lastIndexOf(',') > s.lastIndexOf('.')) {
        s = s.replace(/\./g, '').replace(',', '.');
      } else {
        s = s.replace(/,/g, '');
      }
    } else if (s.indexOf(',') >= 0) {
      var groups = s.split(',');
      var thousands = groups.length > 1 && groups.slice(1).every(function (g) {
        return /^\d{3}$/.test(g);
      });
      s = thousands ? groups.join('') : s.replace(',', '.');
    }
    if (s === '' || s === '-' || s === '+') return null;
    var n = Number(s);
    if (!isFinite(n)) return null;
    return negative ? -n : n;
  }

  function isNum(v) { return typeof v === 'number' && isFinite(v); }

  /* Fixed decimals, but "-" when the value is missing so tables stay legible. */
  function fmt(value, decimals, dash) {
    if (!isNum(value)) return dash === undefined ? '–' : dash;
    var d = decimals === undefined ? 2 : decimals;
    var out = value.toFixed(d);
    if (Object.is(Number(out), -0)) out = (0).toFixed(d);
    return out;
  }

  /* Significant figures, for quantities whose magnitude varies wildly
   * (resistivities from 5 to 20 000 ohm-m, transmissivities from 0.01 to 500). */
  function sig(value, digits) {
    if (!isNum(value)) return '–';
    if (value === 0) return '0';
    var n = digits || 3;
    var mag = Math.floor(Math.log(Math.abs(value)) / Math.LN10);
    var dec = Math.max(0, n - 1 - mag);
    if (dec > 6) return value.toExponential(n - 1);
    if (Math.abs(value) >= Math.pow(10, n + 4)) return value.toExponential(n - 1);
    return value.toFixed(dec);
  }

  function thousands(value, decimals) {
    if (!isNum(value)) return '–';
    return value.toLocaleString('en-GB', {
      minimumFractionDigits: decimals === undefined ? 0 : decimals,
      maximumFractionDigits: decimals === undefined ? 0 : decimals,
    });
  }

  function money(value, decimals) {
    if (!isNum(value)) return '–';
    return 'US$ ' + thousands(value, decimals === undefined ? 2 : decimals);
  }

  function clamp(v, lo, hi) { return v < lo ? lo : (v > hi ? hi : v); }

  function round(value, step) {
    if (!isNum(value) || !step) return value;
    return Math.round(value / step) * step;
  }

  function mean(values) {
    var xs = values.filter(isNum);
    if (!xs.length) return null;
    return xs.reduce(function (a, b) { return a + b; }, 0) / xs.length;
  }

  function median(values) {
    var xs = values.filter(isNum).slice().sort(function (a, b) { return a - b; });
    if (!xs.length) return null;
    var mid = Math.floor(xs.length / 2);
    return xs.length % 2 ? xs[mid] : (xs[mid - 1] + xs[mid]) / 2;
  }

  function sum(values) {
    return values.filter(isNum).reduce(function (a, b) { return a + b; }, 0);
  }

  function range(n) {
    var out = [];
    for (var i = 0; i < n; i++) out.push(i);
    return out;
  }

  function linspace(a, b, n) {
    if (n < 2) return [a];
    var out = [], step = (b - a) / (n - 1);
    for (var i = 0; i < n; i++) out.push(a + step * i);
    return out;
  }

  function logspace(a, b, n) {
    return linspace(Math.log(a), Math.log(b), n).map(Math.exp);
  }

  /* ------------------------------------------------------------- dates */

  var MONTHS = ['january', 'february', 'march', 'april', 'may', 'june', 'july',
                'august', 'september', 'october', 'november', 'december'];

  /* Field sheets date things as "10/05/2018", "1st April, 2017" or an Excel
   * serial. All three have to land on the same day. Day-first is assumed for
   * the ambiguous slash form, which is how the Sierra Leone sheets are written. */
  function parseDate(value) {
    if (value === null || value === undefined || value === '') return null;
    if (value instanceof Date) return isNaN(value.getTime()) ? null : value;
    if (typeof value === 'number' && isFinite(value)) return excelSerialToDate(value);
    var s = String(value).trim();
    if (!s) return null;
    var m = /^(\d{4})-(\d{1,2})-(\d{1,2})/.exec(s);
    if (m) return mkDate(+m[1], +m[2], +m[3]);
    m = /^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/.exec(s);
    if (m) {
      var d = +m[1], mo = +m[2], y = +m[3];
      if (d > 12 && mo <= 12) { /* unambiguous day-first */ }
      else if (mo > 12 && d <= 12) { var t = d; d = mo; mo = t; }
      if (y < 100) y += y < 70 ? 2000 : 1900;
      return mkDate(y, mo, d);
    }
    m = /^(\d{1,2})\s*(?:st|nd|rd|th)?\s+([A-Za-z]+),?\s*(\d{4})$/.exec(s);
    if (m) {
      var mi = monthIndex(m[2]);
      if (mi >= 0) return mkDate(+m[3], mi + 1, +m[1]);
    }
    m = /^([A-Za-z]+)\s+(\d{1,2})\s*(?:st|nd|rd|th)?,?\s*(\d{4})$/.exec(s);
    if (m) {
      var mj = monthIndex(m[1]);
      if (mj >= 0) return mkDate(+m[3], mj + 1, +m[2]);
    }
    var parsed = new Date(s);
    return isNaN(parsed.getTime()) ? null : parsed;
  }

  function monthIndex(name) {
    var lower = String(name).toLowerCase();
    for (var i = 0; i < MONTHS.length; i++) {
      if (MONTHS[i].indexOf(lower) === 0 || lower.indexOf(MONTHS[i].slice(0, 3)) === 0) {
        if (MONTHS[i].slice(0, 3) === lower.slice(0, 3)) return i;
      }
    }
    return -1;
  }

  function mkDate(y, m, d) {
    var dt = new Date(Date.UTC(y, m - 1, d));
    return isNaN(dt.getTime()) ? null : dt;
  }

  /* Excel stores dates as days since 1900-01-00, with the 1900 leap year bug. */
  function excelSerialToDate(serial) {
    if (serial < 1) return null;
    var days = Math.floor(serial);
    if (days > 59) days -= 1;                       // skip the phantom 1900-02-29
    var ms = (days - 1) * 86400000 + Date.UTC(1900, 0, 1);
    var frac = serial - Math.floor(serial);
    return new Date(ms + Math.round(frac * 86400000));
  }

  /* A time-of-day serial as Python prints the datetime.time openpyxl makes
   * of it: "13:30:00", with microseconds only when there are any. openpyxl
   * rounds to the millisecond, and so does this. */
  function excelSerialToClock(serial) {
    var ms = Math.round(serial * 86400000);
    if (ms >= 86400000) return excelSerialToDate(1);
    var two = function (n) { return String(n).padStart(2, '0'); };
    var text = two(Math.floor(ms / 3600000)) + ':' + two(Math.floor(ms / 60000) % 60) +
      ':' + two(Math.floor(ms / 1000) % 60);
    return ms % 1000 ? text + '.' + String((ms % 1000) * 1000).padStart(6, '0') : text;
  }

  function formatDate(value) {
    var d = parseDate(value);
    if (!d) return value ? String(value) : '';
    var dd = String(d.getUTCDate()).padStart(2, '0');
    var mm = String(d.getUTCMonth() + 1).padStart(2, '0');
    return dd + '/' + mm + '/' + d.getUTCFullYear();
  }

  function formatDateLong(value) {
    var d = parseDate(value);
    if (!d) return value ? String(value) : '';
    var month = MONTHS[d.getUTCMonth()];
    return d.getUTCDate() + ' ' + month.charAt(0).toUpperCase() + month.slice(1) +
      ' ' + d.getUTCFullYear();
  }

  function today() {
    var d = new Date();
    return new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  }

  /* ------------------------------------------------------------ strings */

  function slug(text) {
    return String(text || '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'item';
  }

  function titleCase(text) {
    return String(text || '').replace(/\w\S*/g, function (w) {
      return w.charAt(0).toUpperCase() + w.slice(1).toLowerCase();
    });
  }

  function escapeHtml(text) {
    return String(text === null || text === undefined ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }

  function escapeXml(text) {
    return xmlText(String(text === null || text === undefined ? '' : text)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&apos;'));
  }

  /* A text without the characters XML 1.0 does not allow, such as the vertical
   * tab that text copied from Word has for a soft line break: with one of them
   * in it a document does not open and a picture does not load. With the u flag
   * half of a surrogate pair matches and a whole one does not. */
  function xmlText(text) {
    // oxlint-disable-next-line no-control-regex
    return text.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\ufffe\uffff\u{d800}-\u{dfff}]/gu, '');
  }

  function plural(n, one, many) {
    return n === 1 ? one : (many || one + 's');
  }

  /* A sentence list: "a", "a and b", "a, b and c". */
  function joinList(items) {
    var xs = (items || []).filter(function (x) { return x !== null && x !== undefined && x !== ''; })
      .map(String);
    if (!xs.length) return '';
    if (xs.length === 1) return xs[0];
    return xs.slice(0, -1).join(', ') + ' and ' + xs[xs.length - 1];
  }

  function normaliseKey(text) {
    return String(text || '').toLowerCase().replace(/[^a-z0-9]+/g, '');
  }

  /* -------------------------------------------------------- byte helpers */

  function utf8(text) {
    return new TextEncoder().encode(text);
  }

  function concatBytes(chunks) {
    var total = chunks.reduce(function (a, c) { return a + c.length; }, 0);
    var out = new Uint8Array(total), at = 0;
    chunks.forEach(function (c) { out.set(c, at); at += c.length; });
    return out;
  }

  function bytesToBase64(bytes) {
    var chunk = 0x8000, parts = [];
    for (var i = 0; i < bytes.length; i += chunk) {
      parts.push(String.fromCharCode.apply(
        null, bytes.subarray(i, Math.min(i + chunk, bytes.length))));
    }
    return btoa(parts.join(''));
  }

  function base64ToBytes(b64) {
    var bin = atob(String(b64).replace(/^data:[^,]*,/, ''));
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    return out;
  }

  var CRC_TABLE = (function () {
    var table = new Uint32Array(256);
    for (var n = 0; n < 256; n++) {
      var c = n;
      for (var k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
      table[n] = c >>> 0;
    }
    return table;
  }());

  function crc32(bytes) {
    var c = 0xFFFFFFFF;
    for (var i = 0; i < bytes.length; i++) {
      c = CRC_TABLE[(c ^ bytes[i]) & 0xFF] ^ (c >>> 8);
    }
    return (c ^ 0xFFFFFFFF) >>> 0;
  }

  async function deflateRaw(bytes) {
    if (typeof CompressionStream === 'undefined') return null;
    try {
      var stream = new Blob([bytes]).stream()
        .pipeThrough(new CompressionStream('deflate-raw'));
      return new Uint8Array(await new Response(stream).arrayBuffer());
    } catch (e) {
      return null;   /* fall back to stored entries; still a valid archive */
    }
  }

  async function decompress(bytes, format) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('This browser cannot decompress .xlsx files. ' +
        'Use a current version of Chrome, Edge, Firefox or Safari.');
    }
    var stream = new Blob([bytes]).stream()
      .pipeThrough(new DecompressionStream(format));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function inflateRaw(bytes) {
    return decompress(bytes, 'deflate-raw');
  }

  /* zlib-wrapped deflate: what a PDF /FlateDecode stream carries. A few
   * writers emit the raw stream without the two-byte zlib header, so fall
   * back rather than failing the whole document. */
  async function inflate(bytes) {
    try {
      return await decompress(bytes, 'deflate');
    } catch (e) {
      return inflateRaw(bytes);
    }
  }

  /* ----------------------------------------------------------- ZIP read */

  /* Reads a ZIP container from its central directory, which is the only
   * reliable way: Excel and Word both write streamed entries whose local
   * headers carry zero sizes. Returns {path: Uint8Array}. */
  async function unzip(buffer) {
    var data = buffer instanceof Uint8Array ? buffer : new Uint8Array(buffer);
    var view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    var eocd = -1;
    for (var i = data.length - 22; i >= 0 && i >= data.length - 22 - 65536; i--) {
      if (view.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error('Not a ZIP file (no end-of-directory record).');
    var count = view.getUint16(eocd + 10, true);
    var start = view.getUint32(eocd + 16, true);
    var files = {};
    var at = start;
    for (var n = 0; n < count; n++) {
      if (view.getUint32(at, true) !== 0x02014b50) break;
      var method = view.getUint16(at + 10, true);
      var compressedSize = view.getUint32(at + 20, true);
      var nameLen = view.getUint16(at + 28, true);
      var extraLen = view.getUint16(at + 30, true);
      var commentLen = view.getUint16(at + 32, true);
      var localAt = view.getUint32(at + 42, true);
      var name = new TextDecoder().decode(data.subarray(at + 46, at + 46 + nameLen));
      at += 46 + nameLen + extraLen + commentLen;
      if (/\/$/.test(name)) continue;                       // directory entry
      var lNameLen = view.getUint16(localAt + 26, true);
      var lExtraLen = view.getUint16(localAt + 28, true);
      var dataAt = localAt + 30 + lNameLen + lExtraLen;
      var raw = data.subarray(dataAt, dataAt + compressedSize);
      files[name] = method === 0 ? raw : await inflateRaw(raw);
    }
    return files;
  }

  /* ---------------------------------------------------------- ZIP write */

  /* Writes a ZIP the way Word expects: [Content_Types].xml first and stored,
   * everything else deflated when the browser can. */
  async function zip(entries) {
    var locals = [], central = [], offset = 0;
    for (var i = 0; i < entries.length; i++) {
      var entry = entries[i];
      var name = utf8(entry.name);
      var body = typeof entry.data === 'string' ? utf8(entry.data) : entry.data;
      var crc = crc32(body);
      var stored = entry.store === true;
      var payload = stored ? null : await deflateRaw(body);
      var method = 0;
      if (payload && payload.length < body.length) { method = 8; }
      else { payload = body; method = 0; }

      var local = new Uint8Array(30 + name.length);
      var lv = new DataView(local.buffer);
      lv.setUint32(0, 0x04034b50, true);
      lv.setUint16(4, 20, true);              // version needed
      lv.setUint16(6, 0x0800, true);          // UTF-8 names
      lv.setUint16(8, method, true);
      lv.setUint16(10, 0, true);              // time
      lv.setUint16(12, 0x21, true);           // date (1996-01-01, deterministic)
      lv.setUint32(14, crc, true);
      lv.setUint32(18, payload.length, true);
      lv.setUint32(22, body.length, true);
      lv.setUint16(26, name.length, true);
      lv.setUint16(28, 0, true);
      local.set(name, 30);
      locals.push(local, payload);

      var dir = new Uint8Array(46 + name.length);
      var dv = new DataView(dir.buffer);
      dv.setUint32(0, 0x02014b50, true);
      dv.setUint16(4, 20, true);
      dv.setUint16(6, 20, true);
      dv.setUint16(8, 0x0800, true);
      dv.setUint16(10, method, true);
      dv.setUint16(12, 0, true);
      dv.setUint16(14, 0x21, true);
      dv.setUint32(16, crc, true);
      dv.setUint32(20, payload.length, true);
      dv.setUint32(24, body.length, true);
      dv.setUint16(28, name.length, true);
      dv.setUint32(42, offset, true);
      dir.set(name, 46);
      central.push(dir);

      offset += local.length + payload.length;
    }
    var dirBytes = concatBytes(central);
    var end = new Uint8Array(22);
    var ev = new DataView(end.buffer);
    ev.setUint32(0, 0x06054b50, true);
    ev.setUint16(8, entries.length, true);
    ev.setUint16(10, entries.length, true);
    ev.setUint32(12, dirBytes.length, true);
    ev.setUint32(16, offset, true);
    return concatBytes(locals.concat([dirBytes, end]));
  }

  /* --------------------------------------------------------------- XLSX */

  var A1 = /^([A-Z]+)(\d+)$/;

  function colIndex(letters) {
    var n = 0;
    for (var i = 0; i < letters.length; i++) {
      n = n * 26 + (letters.charCodeAt(i) - 64);
    }
    return n - 1;
  }

  /* Reads an .xlsx into {name, rows} sheets, rows being ragged arrays of
   * numbers, strings, Dates and nulls - the same shape the Python readers see
   * from openpyxl, so the parsers can be written once against it. */
  async function readXlsx(buffer) {
    var files = await unzip(buffer);
    var parser = new DOMParser();
    function doc(path) {
      var bytes = files[path] || files[path.replace(/^\//, '')];
      if (!bytes) return null;
      return parser.parseFromString(new TextDecoder().decode(bytes), 'application/xml');
    }

    var shared = [];
    var sst = doc('xl/sharedStrings.xml');
    if (sst) {
      $$('si', sst.documentElement).forEach(function (si) {
        /* <si> is either a single <t> or a run of <r><t>; drop <rPh> ruby. */
        var text = '';
        $$('t', si).forEach(function (t) {
          if (t.parentNode && t.parentNode.nodeName === 'rPh') return;
          text += t.textContent;
        });
        shared.push(text);
      });
    }

    /* Number formats decide whether a numeric cell is a date. */
    var dateStyles = {};
    var styles = doc('xl/styles.xml');
    if (styles) {
      var customDate = {};
      $$('numFmt', styles.documentElement).forEach(function (f) {
        var code = f.getAttribute('formatCode') || '';
        if (/[dmyhs]/i.test(code.replace(/\[[^\]]*\]/g, '').replace(/"[^"]*"/g, ''))) {
          customDate[f.getAttribute('numFmtId')] = true;
        }
      });
      var cellXfs = $$('cellXfs > xf', styles.documentElement);
      if (!cellXfs.length) {
        var holder = $$('cellXfs', styles.documentElement)[0];
        cellXfs = holder ? $$('xf', holder) : [];
      }
      cellXfs.forEach(function (xf, i) {
        var id = xf.getAttribute('numFmtId');
        var builtin = (id >= 14 && id <= 22) || (id >= 45 && id <= 47);
        if (builtin || customDate[id]) dateStyles[i] = true;
      });
    }

    /* Sheet order and names come from the workbook and its relationships. */
    var rels = {};
    var relsDoc = doc('xl/_rels/workbook.xml.rels');
    if (relsDoc) {
      $$('Relationship', relsDoc.documentElement).forEach(function (r) {
        var target = r.getAttribute('Target') || '';
        if (target.charAt(0) === '/') target = target.slice(1);
        else if (target.indexOf('xl/') !== 0) target = 'xl/' + target.replace(/^\.\//, '');
        rels[r.getAttribute('Id')] = target;
      });
    }
    var book = doc('xl/workbook.xml');
    var sheets = [];
    if (book) {
      $$('sheets > sheet', book.documentElement).forEach(function (s, i) {
        var rid = s.getAttribute('r:id') || s.getAttributeNS(
          'http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id');
        sheets.push({
          name: s.getAttribute('name') || ('Sheet' + (i + 1)),
          path: rels[rid] || ('xl/worksheets/sheet' + (i + 1) + '.xml'),
          state: s.getAttribute('state') || 'visible',
        });
      });
    }
    if (!sheets.length) {
      Object.keys(files).filter(function (p) {
        return /^xl\/worksheets\/sheet\d+\.xml$/.test(p);
      }).sort().forEach(function (p, i) {
        sheets.push({ name: 'Sheet' + (i + 1), path: p, state: 'visible' });
      });
    }

    return sheets.map(function (sheet) {
      var sd = doc(sheet.path);
      var rows = [];
      if (sd) {
        $$('sheetData > row', sd.documentElement).forEach(function (rowNode) {
          var rowIndex = parseInt(rowNode.getAttribute('r'), 10);
          var cells = [];
          $$('c', rowNode).forEach(function (c) {
            var ref = c.getAttribute('r') || '';
            var m = A1.exec(ref);
            var idx = m ? colIndex(m[1]) : cells.length;
            var type = c.getAttribute('t') || 'n';
            var value = null;
            if (type === 'inlineStr') {
              var isNode = $$('is', c)[0];
              value = isNode ? $$('t', isNode).map(function (t) { return t.textContent; }).join('') : '';
            } else {
              var v = $$('v', c)[0];
              var raw = v ? v.textContent : null;
              if (raw === null || raw === '') value = null;
              else if (type === 's') value = shared[parseInt(raw, 10)];
              else if (type === 'str' || type === 'e') value = raw;
              else if (type === 'b') value = raw === '1';
              else {
                var num = Number(raw);
                var styleIdx = parseInt(c.getAttribute('s') || '0', 10);
                /* A date-formatted serial under one day is a time of day,
                 * which openpyxl hands the Python readers as a time and they
                 * print as "13:30:00". It used to come through as null, so
                 * a drilling log's From and To times typed as times were
                 * lost here and kept there. */
                if (dateStyles[styleIdx] && isFinite(num) && num >= 0 && num < 1) {
                  value = excelSerialToClock(num);
                } else {
                  value = (dateStyles[styleIdx] && isFinite(num) && num > 0)
                    ? excelSerialToDate(num) : (isFinite(num) ? num : raw);
                }
              }
            }
            if (typeof value === 'string') {
              value = value.replace(/ /g, ' ');
              if (!value.trim()) value = value.trim() === '' && value !== '' ? null : value;
            }
            while (cells.length < idx) cells.push(null);
            cells[idx] = value;
          });
          while (rows.length < rowIndex - 1) rows.push([]);
          rows[rowIndex - 1] = cells;
        });
      }
      return { name: sheet.name, rows: rows, hidden: sheet.state !== 'visible' };
    }).filter(function (s) { return !s.hidden; });
  }

  /* ------------------------------------------------------------ writing */

  /* A minimal .xlsx writer, enough for the BoQ and template downloads.
   * sheets: [{name, rows: [[cell, ...], ...]}] */
  async function writeXlsx(sheets) {
    /* Object.create(null), not {}: `'constructor' in {}` is true, so a cell
     * whose text happens to be the name of something on Object.prototype got
     * that inherited value back as its index and the workbook came out
     * corrupt. "Constructor" is a plausible typo for "Contractor". */
    var strings = [], stringIndex = Object.create(null);
    function sharedIndex(text) {
      if (!(text in stringIndex)) {
        stringIndex[text] = strings.length;
        strings.push(text);
      }
      return stringIndex[text];
    }
    function colName(i) {
      var s = '';
      i += 1;
      while (i > 0) {
        var rem = (i - 1) % 26;
        s = String.fromCharCode(65 + rem) + s;
        i = Math.floor((i - 1) / 26);
      }
      return s;
    }
    /* A cell is a bare value, or {v, bold, flag} when it needs a style. The
     * flag style is the amber fill the review workbook uses to mark a value a
     * human still has to check - the same signal openpyxl paints server side. */
    var STYLE_INDEX = { plain: 0, bold: 1, flag: 2, boldflag: 3 };
    function styleFor(cell, rowIndex) {
      var bold = rowIndex === 0, flag = false;
      if (cell && typeof cell === 'object' && !(cell instanceof Date)) {
        if (cell.bold !== undefined) bold = !!cell.bold;
        flag = !!cell.flag;
      }
      var key = (bold ? 'bold' : '') + (flag ? 'flag' : '');
      return STYLE_INDEX[key || 'plain'];
    }
    var sheetXml = sheets.map(function (sheet) {
      var body = (sheet.rows || []).map(function (row, r) {
        var cells = (row || []).map(function (cell, c) {
          var value = cell && typeof cell === 'object' && !(cell instanceof Date)
            ? cell.v : cell;
          var index = styleFor(cell, r);
          if (value === null || value === undefined || value === '') {
            /* an empty but flagged cell still has to carry its colour: a blank
             * where a number belongs is exactly the thing to review */
            if (!index) return '';
            return '<c r="' + colName(c) + (r + 1) + '" s="' + index + '"/>';
          }
          var ref = colName(c) + (r + 1);
          var style = index ? ' s="' + index + '"' : '';
          if (typeof value === 'number' && isFinite(value)) {
            return '<c r="' + ref + '"' + style + '><v>' + value + '</v></c>';
          }
          return '<c r="' + ref + '"' + style + ' t="s"><v>' +
            sharedIndex(String(value)) + '</v></c>';
        }).join('');
        return cells ? '<row r="' + (r + 1) + '">' + cells + '</row>' : '';
      }).join('');
      var widths = (sheet.widths || []).map(function (w, i) {
        return w ? '<col min="' + (i + 1) + '" max="' + (i + 1) +
          '" width="' + w + '" customWidth="1"/>' : '';
      }).join('');
      return '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        (widths ? '<cols>' + widths + '</cols>' : '') +
        '<sheetData>' + body + '</sheetData></worksheet>';
    });

    var sst = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
      '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" count="' +
      strings.length + '" uniqueCount="' + strings.length + '">' +
      strings.map(function (s) {
        return '<si><t xml:space="preserve">' + escapeXml(s) + '</t></si>';
      }).join('') + '</sst>';

    var entries = [
      { name: '[Content_Types].xml', store: true, data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">' +
        '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
        '<Default Extension="xml" ContentType="application/xml"/>' +
        '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>' +
        sheets.map(function (s, i) {
          return '<Override PartName="/xl/worksheets/sheet' + (i + 1) +
            '.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>';
        }).join('') +
        '<Override PartName="/xl/sharedStrings.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sharedStrings+xml"/>' +
        '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>' +
        '</Types>' },
      { name: '_rels/.rels', data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>' +
        '</Relationships>' },
      { name: 'xl/workbook.xml', data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" ' +
        'xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>' +
        sheets.map(function (s, i) {
          return '<sheet name="' + escapeXml(String(s.name).slice(0, 31).replace(/[\\\/\?\*\[\]:]/g, '-')) +
            '" sheetId="' + (i + 1) + '" r:id="rId' + (i + 1) + '"/>';
        }).join('') + '</sheets></workbook>' },
      { name: 'xl/_rels/workbook.xml.rels', data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' +
        sheets.map(function (s, i) {
          return '<Relationship Id="rId' + (i + 1) +
            '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet' +
            (i + 1) + '.xml"/>';
        }).join('') +
        '<Relationship Id="rId' + (sheets.length + 1) +
        '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/sharedStrings" Target="sharedStrings.xml"/>' +
        '<Relationship Id="rId' + (sheets.length + 2) +
        '" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>' +
        '</Relationships>' },
      { name: 'xl/styles.xml', data:
        '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>' +
        '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">' +
        '<fonts count="2"><font><sz val="11"/><name val="Calibri"/></font>' +
        '<font><b/><sz val="11"/><name val="Calibri"/></font></fonts>' +
        '<fills count="3"><fill><patternFill patternType="none"/></fill>' +
        '<fill><patternFill patternType="gray125"/></fill>' +
        '<fill><patternFill patternType="solid"><fgColor rgb="FFFFE08A"/>' +
        '<bgColor indexed="64"/></patternFill></fill></fills>' +
        '<borders count="1"><border/></borders>' +
        '<cellStyleXfs count="1"><xf/></cellStyleXfs>' +
        '<cellXfs count="4"><xf xfId="0"/>' +
        '<xf fontId="1" applyFont="1" xfId="0"/>' +
        '<xf fillId="2" applyFill="1" xfId="0"/>' +
        '<xf fontId="1" fillId="2" applyFont="1" applyFill="1" xfId="0"/></cellXfs>' +
        '</styleSheet>' },
      { name: 'xl/sharedStrings.xml', data: sst },
    ].concat(sheetXml.map(function (xml, i) {
      return { name: 'xl/worksheets/sheet' + (i + 1) + '.xml', data: xml };
    }));

    return zip(entries);
  }

  /* ---------------------------------------------------------------- CSV */

  function parseCsv(text, options) {
    var opts = options || {};
    var rows = [], row = [], field = '', quoted = false, i = 0;
    var src = String(text).replace(/^﻿/, '');
    while (i < src.length) {
      var ch = src[i];
      if (quoted) {
        if (ch === '"') {
          if (src[i + 1] === '"') { field += '"'; i += 2; continue; }
          quoted = false; i++; continue;
        }
        field += ch; i++; continue;
      }
      if (ch === '"') { quoted = true; i++; continue; }
      if (ch === ',') { row.push(field); field = ''; i++; continue; }
      if (ch === '\r') { i++; continue; }
      if (ch === '\n') { row.push(field); rows.push(row); row = []; field = ''; i++; continue; }
      field += ch; i++;
    }
    if (field !== '' || row.length) { row.push(field); rows.push(row); }
    rows = rows.filter(function (r) {
      return r.length > 1 || (r[0] !== undefined && r[0] !== '');
    });
    if (opts.raw) return rows;
    var header = rows.shift() || [];
    return rows.map(function (r) {
      var obj = {};
      header.forEach(function (h, j) { obj[h.trim()] = r[j] === undefined ? '' : r[j]; });
      return obj;
    });
  }

  /* ---------------------------------------------------------------- YAML
   *
   * Enough of YAML to read a project file the Streamlit app saved: block
   * mappings, block sequences (a sequence in a sequence too, "- - 8.0", as
   * PyYAML writes the ledger's zones and bands of rock), quoted and plain
   * scalars with every escape PyYAML writes in double quotes (a name with an
   * accent comes out "Kp\xE8t\xE8ma"), and the line folding PyYAML applies
   * to long scalars, quoted or not. Flow style, anchors, tags, multiple
   * documents and block scalars are not supported and raise, because a reader
   * that half-understands a file is worse than one that says it cannot read it
   * - the caller reports the file as skipped rather than importing nonsense.
   */
  function parseYaml(text) {
    var lines = String(text).replace(/\r\n?/g, '\n').split('\n');
    var at = 0;

    /* A blank line, a comment or a document marker, between the values: a
     * line inside a quoted scalar is never one, whatever it holds. */
    function skippable(line) {
      return !line.trim() || /^\s*#/.test(line) || /^(---|\.\.\.)\s*$/.test(line);
    }

    /* The next line that holds a value, or null at the end. */
    function current() {
      while (at < lines.length && skippable(lines[at])) at += 1;
      return at < lines.length ? lines[at] : null;
    }

    function indentOf(line) { return /^ */.exec(line)[0].length; }

    var ESCAPES = { '0': '\0', a: '\x07', b: '\b', t: '\t', '\t': '\t', n: '\n', v: '\v',
      f: '\f', r: '\r', e: '\x1b', ' ': ' ', '"': '"', '/': '/', '\\': '\\', N: '\x85',
      _: '\xa0', L: ' ', P: ' ' };
    var HEX_ESCAPES = { x: 2, u: 4, U: 8 };

    /* The body of a double-quoted scalar, its escapes read one at a time
     * from the left, so "\\n" is a backslash and an n, not a line break. */
    function unescapeDouble(body) {
      var out = '';
      for (var i = 0; i < body.length; i++) {
        var ch = body.charAt(i);
        if (ch !== '\\') { out += ch; continue; }
        var next = body.charAt(i + 1);
        if (Object.prototype.hasOwnProperty.call(HEX_ESCAPES, next)) {
          var digits = body.substr(i + 2, HEX_ESCAPES[next]);
          if (digits.length !== HEX_ESCAPES[next] || !/^[0-9A-Fa-f]+$/.test(digits)) {
            throw new Error('unreadable YAML escape: \\' + next + digits);
          }
          out += String.fromCodePoint(parseInt(digits, 16));
          i += 1 + HEX_ESCAPES[next];
          continue;
        }
        if (!Object.prototype.hasOwnProperty.call(ESCAPES, next)) {
          throw new Error('unreadable YAML escape: \\' + next);
        }
        out += ESCAPES[next];
        i += 1;
      }
      return out;
    }

    function scalar(token) {
      var s = String(token).trim();
      if (s === '' || s === '~' || s === 'null' || s === 'Null' || s === 'NULL') return null;
      if (s === 'true' || s === 'True') return true;
      if (s === 'false' || s === 'False') return false;
      if (s.charAt(0) === '"' && s.charAt(s.length - 1) === '"' && s.length > 1) {
        return unescapeDouble(s.slice(1, -1));
      }
      if (s.charAt(0) === "'" && s.charAt(s.length - 1) === "'" && s.length > 1) {
        return s.slice(1, -1).replace(/''/g, "'");
      }
      /* The empty collections, which are the only flow syntax PyYAML emits
       * for a project file - and it emits them often: serialize_project
       * always writes rates_overrides, committee, sources, summary and asset,
       * and any one of them being empty comes out as {} or [] on one line.
       * Rejecting those made every Streamlit-saved project unreadable here,
       * which the portfolio and registry pickers reported only as a count of
       * skipped files, while two places in the app and the user guide said
       * the two apps could read each other's projects. A non-empty flow
       * collection is still refused: this parser genuinely cannot read one,
       * and guessing is worse than saying so. */
      if (s === '{}') return {};
      if (s === '[]') return [];
      if (s.charAt(0) === '[' || s.charAt(0) === '{' || s.charAt(0) === '&' ||
          s.charAt(0) === '*' || s.charAt(0) === '!' || s.charAt(0) === '|' ||
          s.charAt(0) === '>') {
        throw new Error('unsupported YAML construct: ' + s.slice(0, 12));
      }
      /* numbers as YAML 1.1 reads them, which is how PyYAML reads and writes
       * them: a float has a point ("1e3" is text, and PyYAML writes it so,
       * unquoted), digits may be grouped with underscores, and .inf and .nan
       * are words of their own */
      if (/^[-+]?(0|[1-9][0-9_]*)$/.test(s) ||
          /^[-+]?([0-9][0-9_]*)?\.[0-9_]*([eE][-+][0-9]+)?$/.test(s) && /[0-9]/.test(s)) {
        return Number(s.replace(/_/g, ''));
      }
      if (/^[-+]?\.(inf|Inf|INF)$/.test(s)) return s.charAt(0) === '-' ? -Infinity : Infinity;
      if (/^\.(nan|NaN|NAN)$/.test(s)) return NaN;
      return s;
    }

    /* Where a quoted scalar that opens at the start of text closes, or -1
     * where it runs on past it. */
    function closing(text, quote) {
      for (var i = 1; i < text.length; i++) {
        var c = text.charAt(i);
        if (quote === '"' && c === '\\') { i += 1; continue; }
        if (c === quote) {
          if (quote === "'" && text.charAt(i + 1) === "'") { i += 1; continue; }
          return i;
        }
      }
      return -1;
    }

    /* Trailing white space, except, in double quotes, a space an odd run of
     * backslashes escapes ("\ "). */
    function trimEnd(text, quote) {
      var m = /[ \t]+$/.exec(text);
      if (!m) return text;
      var cut = text.length - m[0].length;
      var slashes = quote === '"' ? /\\*$/.exec(text.slice(0, cut))[0].length : 0;
      return slashes % 2 === 1 ? text.slice(0, cut + 1) : text.slice(0, cut);
    }

    /* A quoted scalar PyYAML wrapped over several lines. Every line until it
     * closes is part of it, blank or not, whatever its indent. A line break
     * folds into one space, a blank line into a line break, and in double
     * quotes a line that ends in an odd backslash runs straight on to the
     * next, whose leading space is written "\ " where it has one. */
    function quotedScalar(first) {
      var quote = first.charAt(0);
      var body = first;
      var breaks = 0;
      while (closing(body, quote) < 0) {
        if (at >= lines.length) throw new Error('unclosed YAML quote');
        var raw = lines[at];
        at += 1;
        if (!raw.trim()) { breaks += 1; continue; }
        var part = raw.replace(/^[ \t]+/, '');
        var slashes = /\\*$/.exec(body)[0].length;
        if (quote === '"' && breaks === 0 && slashes % 2 === 1) {
          body = body.slice(0, -1) + part;
        } else {
          body = trimEnd(body, quote) + (breaks ? new Array(breaks + 1).join('\n') : ' ') + part;
        }
        breaks = 0;
      }
      var end = closing(body, quote);
      if (body.slice(end + 1).trim()) throw new Error('unreadable YAML after a quote: ' + body.slice(end + 1, end + 21));
      return scalar(body.slice(0, end + 1));
    }

    /* PyYAML folds a long plain scalar across lines. Once a key has a value on
     * its own line, anything indented deeper belongs to that value and joins
     * with a single space - there is nothing else a deeper line could be. */
    function foldedScalar(first, indent) {
      var parts = [first.trim()];
      for (var line = current(); line !== null && indentOf(line) > indent; line = current()) {
        parts.push(line.trim());
        at += 1;
      }
      /* a plain scalar holds no ": " and no " #", which would make it a
       * mapping or a comment: PyYAML refuses such a file, and so does this */
      parts.forEach(function (part) {
        if (/:(\s|$)/.test(part) || /\s#/.test(part)) {
          throw new Error('unreadable YAML line: ' + part.slice(0, 40));
        }
      });
      return parts.join(' ');
    }

    function value(rest, indent) {
      var first = rest.replace(/^[ \t]+/, '');
      if (first.charAt(0) === '"' || first.charAt(0) === "'") {
        return quotedScalar(trimEnd(first, first.charAt(0)));
      }
      return scalar(foldedScalar(rest, indent));
    }

    /* The key a line of a mapping starts with, and the rest of the line, or
     * null where the line is not "key: value": a plain key ends at the first
     * colon followed by a space or the line's end ("x:y: 1" is the key x:y),
     * and a quoted one at its closing quote. */
    function mappingKey(body) {
      var quote = body.charAt(0);
      if (quote === '"' || quote === "'") {
        var end = closing(body, quote);
        if (end < 0 || body.charAt(end + 1) !== ':' || !/^(\s|$)/.test(body.slice(end + 2))) return null;
        return { key: String(scalar(body.slice(0, end + 1))), rest: body.slice(end + 2) };
      }
      var colon = /:(\s|$)/.exec(body);
      if (!colon || colon.index === 0) return null;
      return { key: String(scalar(body.slice(0, colon.index))), rest: body.slice(colon.index + 1) };
    }

    function parseBlock(indent) {
      if (/^\s*-(\s|$)/.test(current() || '')) return parseSequence(indent);
      return parseMapping(indent);
    }

    function parseSequence(indent) {
      var out = [];
      for (var line = current(); line !== null; line = current()) {
        var here = indentOf(line);
        if (here < indent || !/^\s*-(\s|$)/.test(line)) break;
        if (here > indent) throw new Error('inconsistent YAML indentation');
        var rest = line.slice(here + 1).replace(/^ /, '');
        at += 1;
        if (!rest.trim()) {
          var next = current();
          out.push(next !== null && indentOf(next) > here ? parseBlock(indentOf(next)) : null);
          continue;
        }
        if (/^-(\s|$)/.test(rest)) {
          /* "- - item" starts a sequence in this one, whose dashes align
           * after the outer dash */
          lines[at - 1] = new Array(here + 3).join(' ') + rest;
          at -= 1;
          out.push(parseSequence(here + 2));
          continue;
        }
        if (mappingKey(rest)) {
          /* "- key: value" starts a mapping whose keys align after the dash */
          lines[at - 1] = new Array(here + 3).join(' ') + rest;
          at -= 1;
          out.push(parseMapping(here + 2));
          continue;
        }
        out.push(value(rest, here));
      }
      return out;
    }

    function parseMapping(indent) {
      var out = {};
      for (var line = current(); line !== null; line = current()) {
        var here = indentOf(line);
        if (here < indent) break;
        if (here > indent) throw new Error('inconsistent YAML indentation');
        var body = line.slice(here);
        var split = mappingKey(body);
        if (!split) throw new Error('unreadable YAML line: ' + body.slice(0, 40));
        var key = split.key;
        var rest = split.rest;
        at += 1;
        if (rest.trim() === '') {
          var next = current();
          if (next !== null && indentOf(next) > here) {
            out[key] = parseBlock(indentOf(next));
          } else if (next !== null && indentOf(next) === here && /^\s*-(\s|$)/.test(next)) {
            out[key] = parseSequence(here);
          } else {
            out[key] = null;
          }
          continue;
        }
        out[key] = value(rest, here);
      }
      return out;
    }

    var start = current();
    if (start === null) return null;
    var parsed = parseBlock(indentOf(start));
    if (current() !== null) throw new Error('trailing YAML content');
    return parsed;
  }

  function toCsv(rows, header) {
    var cols = header;
    if (!cols) {
      cols = [];
      rows.forEach(function (r) {
        Object.keys(r).forEach(function (k) {
          if (cols.indexOf(k) < 0) cols.push(k);
        });
      });
    }
    function cell(v) {
      if (v === null || v === undefined) return '';
      var s = String(v);
      return /[",\n\r]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }
    var lines = [cols.map(cell).join(',')];
    rows.forEach(function (r) {
      lines.push(cols.map(function (c) {
        return cell(Array.isArray(r) ? r[cols.indexOf(c)] : r[c]);
      }).join(','));
    });
    return lines.join('\r\n') + '\r\n';
  }

  /* --------------------------------------------------------- file in/out */

  function download(filename, data, mime) {
    var blob = data instanceof Blob ? data
      : new Blob([data], { type: mime || 'application/octet-stream' });
    var url = URL.createObjectURL(blob);
    var a = el('a', { href: url, download: filename });
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
  }

  function readFile(file, as) {
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onerror = function () { reject(reader.error || new Error('Could not read ' + file.name)); };
      reader.onload = function () { resolve(reader.result); };
      if (as === 'text') reader.readAsText(file);
      else if (as === 'dataUrl') reader.readAsDataURL(file);
      else reader.readAsArrayBuffer(file);
    });
  }

  function pickFile(accept, multiple) {
    return new Promise(function (resolve) {
      var input = el('input', {
        type: 'file', accept: accept || '', multiple: !!multiple,
        style: { position: 'fixed', left: '-9999px' },
      });
      input.addEventListener('change', function () {
        var files = Array.prototype.slice.call(/** @type {HTMLInputElement} */ (input).files || []);
        document.body.removeChild(input);
        resolve(multiple ? files : files[0] || null);
      });
      document.body.appendChild(input);
      input.click();
    });
  }

  /* ---------------------------------------------------------- the store */

  /* One observable object holding the whole working session. Pages read from
   * it, write to it, and re-render on change. It round-trips to a .gwt project
   * file and is mirrored into opts.storage (GWT.storage, in gwt-store.js) so
   * a refresh never loses fieldwork. */
  function createStore(initial, options) {
    var opts = options || {};
    var state = JSON.parse(JSON.stringify(initial || {}));
    var listeners = [];
    var saveTimer = null;

    function get(path, fallback) {
      if (!path) return state;
      var node = state;
      var parts = String(path).split('.');
      for (var i = 0; i < parts.length; i++) {
        if (node === null || node === undefined) return fallback;
        node = node[parts[i]];
      }
      return node === undefined ? fallback : node;
    }

    function set(path, value) {
      var parts = String(path).split('.');
      var node = state;
      for (var i = 0; i < parts.length - 1; i++) {
        if (typeof node[parts[i]] !== 'object' || node[parts[i]] === null) {
          node[parts[i]] = {};
        }
        node = node[parts[i]];
      }
      var last = parts[parts.length - 1];
      if (node[last] === value) return value;
      node[last] = value;
      emit(path);
      return value;
    }

    function patch(values) {
      Object.keys(values).forEach(function (k) {
        var parts = k.split('.');
        var node = state;
        for (var i = 0; i < parts.length - 1; i++) {
          if (typeof node[parts[i]] !== 'object' || node[parts[i]] === null) {
            node[parts[i]] = {};
          }
          node = node[parts[i]];
        }
        node[parts[parts.length - 1]] = values[k];
      });
      emit('*');
    }

    function remove(path) {
      var parts = String(path).split('.');
      var node = state;
      for (var i = 0; i < parts.length - 1; i++) {
        node = node[parts[i]];
        if (!node) return;
      }
      delete node[parts[parts.length - 1]];
      emit(path);
    }

    function replace(next) {
      state = JSON.parse(JSON.stringify(next || {}));
      emit('*');
    }

    function subscribe(fn) {
      listeners.push(fn);
      return function () {
        var i = listeners.indexOf(fn);
        if (i >= 0) listeners.splice(i, 1);
      };
    }

    function emit(path) {
      listeners.forEach(function (fn) {
        try { fn(path, state); } catch (e) { console.error(e); }
      });
      if (opts.storage) {
        clearTimeout(saveTimer);
        saveTimer = setTimeout(persist, 400);
      }
    }

    /* Whether the last mirror write went through. A day of fieldwork typed
     * into a browser that has quietly stopped autosaving is the worst thing
     * this app can do to someone, so the transition is reported rather than
     * swallowed. */
    var persistOk = true;
    var failedWith = '';
    var persisting = Promise.resolve(true);

    /* Write the session to storage. Resolves true once it is there, false if
     * it was refused. Writes go one after another, each of the state as it
     * is when its turn comes.
     *
     * A refused write leaves the copy that is already there exactly where it
     * is. An earlier build removed it, on the reasoning that a mirror which
     * has stopped updating is misleading - and what that actually did was
     * delete this morning's drilling log the first time a photograph filled
     * the quota, and the next load opened a blank app. An hour-old copy is
     * worth having; nothing is not, and a warning is not a backup. Storage
     * writes a session in one transaction, so there is never a half-written
     * copy to clear up either. The banner says the copy has stopped being
     * updated, which is true of it rather than of its absence. */
    function persist() {
      if (!opts.storage) return Promise.resolve(true);
      clearTimeout(saveTimer);
      saveTimer = null;
      persisting = persisting.then(function () {
        /* the state as it is when the storage gets to this write, not as
         * it was when it was asked for: a restore may land in between */
        return opts.storage.write(function () { return state; }).then(function () {
          if (!persistOk) {
            persistOk = true;
            failedWith = '';
            if (opts.onPersistRecovered) opts.onPersistRecovered();
          }
          return true;
        }, function (e) {
          /* reported once, and again only if the reason changes: a full
           * disk, then another tab taking the writing over */
          var reason = (e && e.name) || 'Error';
          if (!persistOk && reason === failedWith) return false;
          persistOk = false;
          failedWith = reason;
          /* Whether a copy from an earlier write is still readable. A
           * browser that has refused every write since the tab opened - a
           * private window, or a quota that was already full - is holding
           * nothing at all, and telling someone their morning is mirrored
           * when it is not is worse than any amount of staleness. */
          return opts.storage.hasCopy().catch(function () { return false; })
            .then(function (kept) {
              if (opts.onPersistError) opts.onPersistError(e, kept);
              return false;
            });
        });
      });
      return persisting;
    }

    /* Write now what the autosave was waiting to write, if anything. The
     * page is being hidden or closed: the 400 ms wait would outlast it, and
     * the storage is not synchronous as localStorage was. */
    function flush() {
      if (!opts.storage || saveTimer === null) return Promise.resolve(true);
      return persist();
    }

    /* False once a mirror write has failed and not yet succeeded again. */
    function autosaveOk() { return persistOk; }

    /* Take the saved session as this one. Resolves to where it came from
     * ('indexeddb', or 'localStorage' for an earlier build's copy), or null
     * when there was nothing to take. */
    function restore() {
      if (!opts.storage) return Promise.resolve(null);
      return opts.storage.load().then(function (saved) {
        if (!saved || !saved.state || typeof saved.state !== 'object') return null;
        state = saved.state;
        return saved.from;
      }, function (e) {
        console.error(e);
        return null;
      });
    }

    function forget() {
      if (!opts.storage) return Promise.resolve();
      /* an autosave still waiting would put back what is being cleared */
      clearTimeout(saveTimer);
      saveTimer = null;
      return opts.storage.clear().catch(function () { /* reported by the next write */ });
    }

    return {
      get: get, set: set, patch: patch, remove: remove, replace: replace,
      subscribe: subscribe, persist: persist, flush: flush, restore: restore, forget: forget,
      emit: emit, autosaveOk: autosaveOk,
      get state() { return state; },
    };
  }

  /* ------------------------------------------------------------ UI bits */

  function card(title, children, options) {
    var opts = options || {};
    var head = title ? el('div.card-head', [
      el('h3.card-title', title),
      opts.actions ? el('div.card-actions', opts.actions) : null,
    ]) : null;
    return el('section.card' + (opts.className ? '.' + opts.className : ''), [
      head,
      opts.note ? el('p.card-note', opts.note) : null,
      el('div.card-body', children),
    ]);
  }

  /* A number or a date is a short field: on a phone two of them share a
   * row, where a name or a place takes the whole of it. */
  function shortControl(control) {
    var type = control && control.tagName === 'INPUT'
      ? String(control.getAttribute('type') || '') : '';
    return type === 'number' || type === 'date';
  }

  function field(label, control, hint) {
    return el('label.field' + (shortControl(control) ? '.field-short' : ''), [
      el('span.field-label', label),
      control,
      hint ? el('span.field-hint', hint) : null,
    ]);
  }

  function numberInput(value, onChange, attrs) {
    var input = el('input.input', Object.assign({
      type: 'number', value: isNum(value) ? value : '',
    }, attrs || {}));
    input.addEventListener('change', function () {
      onChange(parseNum(/** @type {HTMLInputElement} */ (input).value));
    });
    return input;
  }

  function textInput(value, onChange, attrs) {
    var input = el('input.input', Object.assign({
      type: 'text', value: value === null || value === undefined ? '' : value,
    }, attrs || {}));
    input.addEventListener('change', function () {
      onChange(/** @type {HTMLInputElement} */ (input).value);
    });
    return input;
  }

  function selectInput(value, choices, onChange, attrs) {
    var select = el('select.input', attrs || {},
      choices.map(function (c) {
        var v = typeof c === 'object' ? c.value : c;
        var lab = typeof c === 'object' ? c.label : c;
        return el('option', { value: v, selected: String(v) === String(value) }, lab);
      }));
    select.addEventListener('change', function () {
      onChange(/** @type {HTMLSelectElement} */ (select).value);
    });
    return select;
  }

  function checkboxInput(value, label, onChange) {
    var input = el('input', { type: 'checkbox', checked: !!value });
    input.addEventListener('change', function () {
      onChange(/** @type {HTMLInputElement} */ (input).checked);
    });
    return el('label.checkbox', [input, el('span', label)]);
  }

  function button(label, onClick, options) {
    var opts = options || {};
    return el('button.btn' + (opts.variant ? '.btn-' + opts.variant : ''), {
      type: 'button', onclick: onClick, disabled: !!opts.disabled,
      title: opts.title || '',
    }, label);
  }

  function badge(text, tone) {
    return el('span.badge' + (tone ? '.badge-' + tone : ''), text);
  }

  /* columns: [{key, label, align, format, phone}]
   *
   * options.stack: on a phone a row stands as a block of its own, each cell
   * under its heading, so the box to fill in or the status to read is on the
   * screen and not a sideways scroll away. A column's `phone` says how it is
   * laid out there: `span` is its width in twelfths of the row (four where
   * none is given), `order` moves it, and `bare` leaves out a heading the
   * value does not need; plain header strings take theirs from the list
   * options.phone. The roles are written out because a row that is laid out
   * as a block stops being read as one. */
  function table(columns, rows, options) {
    var opts = options || {};
    var role = function (name) { return opts.stack ? { role: name } : {}; };
    /* Two shapes, because both read well at the call site: a list of column
     * objects over rows of objects, or plain header strings over rows that
     * are already arrays. A string column indexes its row positionally. */
    columns = columns.map(function (c, i) {
      return typeof c === 'string' ? { key: i, label: c, phone: (opts.phone || [])[i] } : c;
    });
    var head = el('thead', role('rowgroup'), el('tr', role('row'), columns.map(function (c) {
      var classes = [];
      if (c.align === 'right') classes.push('right');
      /* a heading of several words wraps over a column of short values */
      if (String(c.label || '').length > 22) classes.push('long');
      return el('th', Object.assign({ class: classes.join(' ') }, role('columnheader')), c.label);
    })));
    var body = el('tbody', role('rowgroup'), rows.map(function (row, i) {
      return el('tr', Object.assign({ class: opts.rowClass ? opts.rowClass(row, i) : '' },
        role('row')), columns.map(function (c) {
        var raw = typeof c.key === 'function' ? c.key(row, i) : row[c.key];
        var content = c.format ? c.format(raw, row, i) : raw;
        var none = content === null || content === undefined || content === '';
        /* a column with no heading holds an action: none is a blank */
        if (none) content = c.label === '' ? '' : '–';
        var phone = c.phone || {};
        var classes = [];
        if (c.align === 'right') classes.push('right');
        /* a sentence, which a narrow screen gives a width of its own */
        if (typeof content === 'string' && content.length > 40) classes.push('long');
        /* a date or an identifier, which breaks at its hyphens otherwise */
        if (typeof content === 'string' && /^\S{1,24}$/.test(content)) classes.push('word');
        if (opts.stack && phone.bare) classes.push('bare');
        if (opts.stack && none) classes.push('none');
        var cell = el('td', Object.assign({ class: classes.join(' ') }, role('cell')), content);
        if (opts.stack) {
          if (c.label) cell.setAttribute('data-label', c.label);
          if (phone.span) cell.style.setProperty('--span', String(phone.span));
          if (phone.order) cell.style.order = String(phone.order);
        }
        return cell;
      }));
    }));
    var tbl = el('table.data' + (opts.stack ? '.stack' : ''), role('table'), [head, body]);
    if (!rows.length && opts.empty !== false) {
      body.appendChild(el('tr', el('td', { colspan: columns.length, class: 'empty' },
        opts.emptyText || 'Nothing to show yet.')));
    }
    return el('div.table-wrap', tbl);
  }

  /* An editable grid, used for rate overrides, committee members and manual
   * data entry. columns: [{key, label, type, choices, width}]
   *
   * A cell's column heading is not its label, so a screen reader landing in
   * a cell had no name to read. Each control is named by its column and its
   * row. */
  function editableTable(columns, rows, onChange, options) {
    var opts = options || {};
    var data = rows.map(function (r) { return Object.assign({}, r); });

    function fire() { onChange(data.map(function (r) { return Object.assign({}, r); })); }

    function render() {
      var head = el('thead', el('tr', columns.map(function (c) {
        return el('th', { style: c.width ? { width: c.width } : null }, c.label);
      }).concat(opts.fixedRows ? [] : [el('th.right', el('span.sr-only', 'Remove'))])));
      var body = el('tbody', data.map(function (row, i) {
        var cells = columns.map(function (c) {
          var control;
          var named = { class: 'input cell', 'aria-label': c.label + ', row ' + (i + 1) };
          if (c.type === 'number') {
            control = numberInput(row[c.key], function (v) { row[c.key] = v; fire(); },
              Object.assign({ step: c.step || 'any' }, named));
          } else if (c.type === 'select') {
            control = selectInput(row[c.key], c.choices, function (v) {
              row[c.key] = v; fire();
            }, named);
          } else if (c.type === 'readonly') {
            control = el('span.cell-static', row[c.key] === null ||
              row[c.key] === undefined ? '–' : String(row[c.key]));
          } else {
            control = textInput(row[c.key], function (v) { row[c.key] = v; fire(); },
              named);
          }
          return el('td', control);
        });
        if (!opts.fixedRows) {
          var remove = button('×', function () {
            data.splice(i, 1); fire(); render();
          }, { variant: 'ghost', title: 'Remove this row' });
          remove.setAttribute('aria-label', 'Remove row ' + (i + 1));
          cells.push(el('td.right', remove));
        }
        return el('tr', cells);
      }));
      var wrap = el('div.table-wrap', el('table.data.editable', [head, body]));
      var foot = opts.fixedRows ? null : el('div.table-foot', [
        button(opts.addLabel || '+ Add row', function () {
          var blank = {};
          columns.forEach(function (c) { blank[c.key] = c.type === 'number' ? null : ''; });
          data.push(Object.assign(blank, opts.blank || {}));
          fire(); render();
        }, { variant: 'ghost' }),
      ]);
      clear(host);
      append(host, [wrap, foot]);
    }

    var host = el('div.editable-host');
    render();
    return host;
  }

  /* Toasts are read out as they arrive. They go into two live regions that
   * are in the page before any message is, because a region added together
   * with its first message is not reliably announced: an error interrupts
   * (role="alert"), anything else waits for a pause (role="status"). Both
   * sit in the one corner. aria-atomic is off so that a second toast is
   * read on its own, not with every toast still showing. */
  var toastHost = null;
  /** @type {{polite: HTMLElement, alert: HTMLElement} | null} */
  var toastRegions = null;
  function toastRegion(tone) {
    if (!toastHost) {
      toastRegions = {
        polite: el('div.toast-region', { role: 'status', 'aria-live': 'polite',
          'aria-atomic': 'false' }),
        alert: el('div.toast-region', { role: 'alert', 'aria-live': 'assertive',
          'aria-atomic': 'false' }),
      };
      toastHost = el('div.toast-host', [toastRegions.polite, toastRegions.alert]);
      document.body.appendChild(toastHost);
    }
    return tone === 'error' ? toastRegions.alert : toastRegions.polite;
  }
  if (typeof document !== 'undefined') {
    if (document.body) toastRegion();
    else document.addEventListener('DOMContentLoaded', function () { toastRegion(); });
  }

  function toast(message, tone, timeout) {
    var node = el('div.toast' + (tone ? '.toast-' + tone : ''), message);
    toastRegion(tone).appendChild(node);
    setTimeout(function () {
      node.classList.add('leaving');
      setTimeout(function () {
        if (node.parentNode) node.parentNode.removeChild(node);
      }, 300);
    }, timeout || 4200);
    return node;
  }

  /* A dialog is a dialog to assistive technology (role="dialog",
   * aria-modal, named by its title) and to the keyboard: it takes the focus
   * when it opens, Tab and Shift+Tab go round inside it, Escape closes it,
   * and the focus goes back to whatever had it before, or to the page when
   * that has since been drawn again. Dialogs can open over one another (a
   * figure's data over the page), so the keyboard belongs to the last one
   * opened, and Escape closes that one alone. */
  /** @type {Array<{overlay: HTMLElement, box: HTMLElement, close: function(): void}>} */
  var openModals = [];
  var modalCount = 0;
  var FOCUSABLE = 'a[href], button, input, select, textarea, iframe, summary, ' +
    '[tabindex], [contenteditable="true"]';

  /* what Tab can reach inside a node: shown, enabled and in the tab order */
  function focusables(root) {
    return $$(FOCUSABLE, root).filter(function (node) {
      return node.tabIndex >= 0 && !node.disabled && node.type !== 'hidden' &&
        node.getClientRects().length > 0 && !node.closest('[inert]');
    });
  }

  /* the dialog that holds the keyboard. One taken out of the page by other
   * code, rather than by its own close(), no longer does. */
  function topModal() {
    while (openModals.length && !openModals[openModals.length - 1].overlay.isConnected) {
      openModals.pop();
    }
    return openModals.length ? openModals[openModals.length - 1] : null;
  }

  /* Bound once, in the capture phase, so the dialog has the key before
   * anything on the page behind it: Escape closes the dialog and goes no
   * further (the navigation drawer has an Escape of its own). */
  function onModalKey(e) {
    var top = topModal();
    if (!top) return;
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      top.close();
      return;
    }
    if (e.key !== 'Tab') return;
    var stops = focusables(top.box);
    if (!stops.length) {
      e.preventDefault();
      top.box.focus();
      return;
    }
    var first = stops[0], last = stops[stops.length - 1];
    var active = document.activeElement;
    var inside = top.box.contains(active);
    if (e.shiftKey && (!inside || active === first || active === top.box)) {
      e.preventDefault();
      last.focus();
    } else if (!e.shiftKey && (!inside || active === last)) {
      e.preventDefault();
      first.focus();
    }
  }

  /* focus that lands behind the dialog anyway (a click, a script) is
   * brought back into it */
  function onModalFocus(e) {
    var top = topModal();
    if (!top || top.box.contains(/** @type {Node} */ (e.target))) return;
    (focusables(top.box)[0] || top.box).focus();
  }

  var modalKeysBound = false;
  function bindModalKeys() {
    if (modalKeysBound) return;
    modalKeysBound = true;
    document.addEventListener('keydown', onModalKey, true);
    document.addEventListener('focusin', onModalFocus, true);
  }

  function modal(title, body, actions) {
    bindModalKeys();
    var titleId = 'gwt-modal-title-' + (++modalCount);
    var opener = /** @type {HTMLElement | null} */ (document.activeElement);
    var overlay = el('div.modal-overlay');
    var entry;
    function close() {
      var at = openModals.indexOf(entry);
      var wasTop = at >= 0 && at === openModals.length - 1;
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (at < 0) return;
      openModals.splice(at, 1);
      if (!wasTop) return;
      /* back where the keyboard was. A control the page has drawn again
       * since is gone, and the dialog under this one, or else the page
       * itself, takes the focus instead. */
      var back = opener && opener !== document.body && opener.isConnected ? opener : null;
      if (back) back.focus();
      if (back && document.activeElement === back) return;
      var under = topModal();
      if (under) {
        (focusables(under.box)[0] || under.box).focus();
        return;
      }
      var main = /** @type {HTMLElement | null} */ (document.querySelector('main'));
      if (main) main.focus({ preventScroll: true });
    }
    var shut = button('×', close, { variant: 'ghost' });
    shut.setAttribute('aria-label', 'Close');
    var box = el('div.modal', {
      role: 'dialog', 'aria-modal': 'true', 'aria-labelledby': titleId, tabindex: '-1',
    }, [
      el('div.modal-head', [
        el('h3', { id: titleId }, title),
        shut,
      ]),
      el('div.modal-body', body),
      el('div.modal-foot', (actions || []).concat([
        button('Close', close, { variant: 'ghost' }),
      ])),
    ]);
    overlay.appendChild(box);
    overlay.addEventListener('click', function (e) {
      if (e.target === overlay) close();
    });
    entry = { overlay: overlay, box: box, close: close };
    openModals.push(entry);
    document.body.appendChild(overlay);
    (focusables(box)[0] || box).focus();
    return { close: close, node: box };
  }

  /* The data checks produce {level, message, ...}; render them the same way
   * everywhere so a warning never hides at the bottom of a page. */
  function checkList(checks, options) {
    var opts = options || {};
    if (!checks || !checks.length) {
      return el('p.checks-clear', opts.clearText || 'All checks passed.');
    }
    var order = { error: 0, warning: 1, info: 2 };
    var sorted = checks.slice().sort(function (a, b) {
      return (order[a.level] === undefined ? 3 : order[a.level]) -
             (order[b.level] === undefined ? 3 : order[b.level]);
    });
    return el('ul.checks', sorted.map(function (c) {
      return el('li.check.check-' + (c.level || 'info'), [
        badge(c.level === 'error' ? 'Error' : c.level === 'warning' ? 'Check' : 'Note',
          c.level || 'info'),
        el('span.check-text', c.message || String(c)),
        c.detail ? el('span.check-detail', c.detail) : null,
      ]);
    }));
  }

  /* A headline tile: a label, a value and a note.
   *
   * The value is a number and its unit, and it is set large, so it must not
   * run into a paragraph. A value that carries a qualifier in brackets after
   * it - "0.39 m3/h (range over the assumptions, 0.22 to 0.71)" - is drawn
   * with the bracket as a smaller line of its own beneath; the text is the
   * same text, in the same order, only wrapped in an element. A value with
   * no figure in it ("Very poor", "pending") is words, and is set as words. */
  function stat(label, value, note) {
    var parts = [value], words = false;
    if (typeof value === 'string') {
      value = units(value);
      parts = [value];
      var m = /^(.*?\S)(\s+\(.+\))$/.exec(value);
      var head = m ? m[1] : value;
      if (m) parts = [head, el('span.stat-qualifier', m[2])];
      /* words before the figure ("at least 40 m") may break, the figure
       * from its unit may not */
      var figure = m ? null : /^(.*[a-z] )(\S*\d \S+)$/.exec(value);
      if (figure) parts = [figure[1], el('span', { style: { whiteSpace: 'nowrap' } }, figure[2])];
      words = !/\d/.test(head) || head.length > 18;
    }
    return el('div.stat', [
      el('span.stat-label', label),
      el('span.stat-value' + (words ? '.is-text' : ''), parts),
      note ? el('span.stat-note', note) : null,
    ]);
  }

  /* A unit or a chemical formula as it is written on paper. The engine writes
   * both in plain letters (m3/h, uS/cm, deg C, CaCO3), which is what a saved
   * file, a workbook and a report hold; a page reads better with the figure
   * raised or lowered. */
  function units(text) {
    if (text === null || text === undefined) return text;
    return String(text)
      .replace(/\b(c?m)([23])\b/g, function (all, unit, power) {
        return unit + (power === '3' ? '³' : '²');
      })
      .replace(/\buS\/cm\b/g, 'µS/cm')
      .replace(/\bdeg C\b/g, '°C')
      .replace(/\b(Ca|Mg|Na|H)?(CO|NO|SO|PO|NH)([234])\b/g, function (all, before, ion, count) {
        return (before || '') + ion + { 2: '₂', 3: '₃', 4: '₄' }[count];
      });
  }

  function statRow(items) {
    return el('div.stat-row', items);
  }

  function empty(message, action) {
    return el('div.empty-state', [el('p', message), action || null]);
  }

  function section(title, children) {
    return el('div.section', [title ? el('h4.section-title', title) : null, children]);
  }

  function debounce(fn, wait) {
    var timer = null;
    return function () {
      var args = arguments, self = this;
      clearTimeout(timer);
      timer = setTimeout(function () { fn.apply(self, args); }, wait || 200);
    };
  }

  /* Work that holds the page (building a report, reading a PDF) must not
   * freeze it before the spinner has had a chance to paint. */
  function nextFrame() {
    return new Promise(function (resolve) {
      requestAnimationFrame(function () { setTimeout(resolve, 0); });
    });
  }

  async function withBusy(node, label, work) {
    var overlay = el('div.busy', [el('span.spinner'), el('span', label || 'Working…')]);
    /* The overlay is absolutely positioned, so it covers whatever the nearest
     * positioned ancestor is. On a static host that is the whole viewport,
     * which greys out the entire application to say one card is thinking. */
    var positioned = getComputedStyle(node).position !== 'static';
    if (!positioned) node.style.position = 'relative';
    node.appendChild(overlay);
    await nextFrame();
    try {
      return await work();
    } finally {
      if (overlay.parentNode) overlay.parentNode.removeChild(overlay);
      if (!positioned) node.style.position = '';
    }
  }

  Object.assign(S, {
    $: $, $$: $$, el: el, svgEl: svgEl, append: append, clear: clear,
    parseNum: parseNum, isNum: isNum, fmt: fmt, sig: sig, thousands: thousands,
    money: money, clamp: clamp, round: round, mean: mean, median: median,
    sum: sum, range: range, linspace: linspace, logspace: logspace,
    parseDate: parseDate, formatDate: formatDate, formatDateLong: formatDateLong,
    excelSerialToDate: excelSerialToDate, today: today,
    slug: slug, titleCase: titleCase, escapeHtml: escapeHtml, escapeXml: escapeXml, xmlText: xmlText,
    plural: plural, joinList: joinList, normaliseKey: normaliseKey,
    utf8: utf8, concatBytes: concatBytes, bytesToBase64: bytesToBase64,
    base64ToBytes: base64ToBytes, crc32: crc32, zip: zip, unzip: unzip,
    inflate: inflate, inflateRaw: inflateRaw,
    readXlsx: readXlsx, writeXlsx: writeXlsx, parseCsv: parseCsv, toCsv: toCsv,
    parseYaml: parseYaml,
    download: download, readFile: readFile, pickFile: pickFile,
    createStore: createStore,
    card: card, field: field, numberInput: numberInput, textInput: textInput,
    selectInput: selectInput, checkboxInput: checkboxInput, button: button,
    badge: badge, table: table, editableTable: editableTable, toast: toast,
    modal: modal, checkList: checkList, stat: stat, statRow: statRow, units: units,
    empty: empty, section: section, debounce: debounce, nextFrame: nextFrame,
    withBusy: withBusy,
  });
}(typeof window !== 'undefined' ? window : globalThis));
