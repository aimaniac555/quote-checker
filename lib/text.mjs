// Turning a fetched page into the text a reader sees. No network, no disk.

// Names of the HTML entities for code points 160 to 255, in order.
const LATIN1 = ("nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro "
  + "para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave "
  + "Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc "
  + "Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc "
  + "iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml").split(" ");

const ENTITIES = new Map(LATIN1.map((name, i) => [name, String.fromCharCode(160 + i)]));
for (const [name, code] of Object.entries({
  amp: 38, lt: 60, gt: 62, quot: 34, apos: 39, OElig: 338, oelig: 339, Scaron: 352, scaron: 353, Yuml: 376, ensp: 8194,
  emsp: 8195, thinsp: 8201, zwnj: 8204, zwj: 8205, ndash: 8211, mdash: 8212, lsquo: 8216, rsquo: 8217, sbquo: 8218,
  ldquo: 8220, rdquo: 8221, bdquo: 8222, bull: 8226, hellip: 8230, prime: 8242, Prime: 8243, lsaquo: 8249, rsaquo: 8250,
  euro: 8364, trade: 8482, minus: 8722,
})) ENTITIES.set(name, String.fromCharCode(code));

// What bytes 0x80 to 0x9F mean in windows-1252. Old pages also write them as numbers ("&#146;").
const CP1252 = "\u20ac\u0081\u201a\u0192\u201e\u2026\u2020\u2021\u02c6\u2030\u0160\u2039\u0152\u008d\u017d\u008f"
  + "\u0090\u2018\u2019\u201c\u201d\u2022\u2013\u2014\u02dc\u2122\u0161\u203a\u0153\u009d\u017e\u0178";
export const fromCp1252 = (s) => s.replace(/[\u0080-\u009f]/g, (c) => CP1252[c.charCodeAt(0) - 128]);

export function decodeEntities(s) {
  return s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (m, e) => {
    if (e[0] === "#") {
      const n = e[1] === "x" || e[1] === "X" ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      if (!(n > 0 && n < 0x110000)) return " ";
      return fromCp1252(String.fromCodePoint(n));
    }
    return ENTITIES.get(e) ?? m;
  });
}

/** Evens out spaces, quote marks and dashes. Used on both the quote and the page. Capitals and words are left alone. */
export function normalise(s) {
  return String(s)
    .normalize("NFC")
    .replace(/[\u00ad\u200b-\u200d\u2060\ufeff]/g, "")
    .replace(/[\u2018\u2019\u201a\u201b\u2032\u00b4`]/g, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u2033\u00ab\u00bb]/g, '"')
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\u2026/g, "...")
    .replace(/\s+/g, " ")
    .replace(/ ?(["-]) ?/g, "$1")
    .replace(/ (?=[,.;:!?)\]])/g, "")
    .replace(/([([]) /g, "$1")
    .trim();
}

// A link or bold word inside a sentence must not put a space in the middle of it.
const INLINE_TAG = /<\/?(a|abbr|b|bdi|cite|code|dfn|em|font|i|kbd|mark|q|s|small|span|strong|sub|sup|time|u|var|wbr)\b[^>]*>/gi;
// Bold or italics that start or stop in the middle of a word do not split it.
const MID_WORD = /(?<=[\p{L}\p{N}])(?:<\/?(?:b|em|font|i|mark|small|strong|u)>)+(?=[\p{L}\p{N}])/gu;

// A comment, a declaration, or a tag (a ">" inside a quoted attribute does not end it).
const MARKUP = /<!--|<[!?][^>]*>|<(\/?)([a-zA-Z][^\s/>]*)(?=[\s/>])((?:=\s*"[^"]*"|=\s*'[^']*'|=(?!\s*["'])|[^>=])*)>/g;
const RAW_TEXT = new Set(["script", "style", "noscript", "iframe", "title"]);
const NOT_TEXT = new Set(["svg", "template"]);
const VOID = new Set(["area", "base", "br", "col", "embed", "hr", "img", "input", "link", "meta", "source", "track", "wbr"]);
const STRUCK = new Set(["s", "del", "strike"]);

const HIDING_STYLE = /(^|;)\s*(display\s*:\s*none|visibility\s*:\s*hidden|text-decoration(-line)?\s*:[^;]*line-through)/i;
// class="hidden md:block" shows the element on a wider screen, so it is not hidden.
const SHOWN_AGAIN = /:(block|inline|inline-block|flex|inline-flex|grid|inline-grid|table|table-cell|table-row|contents|flow-root|list-item)$/;

/** Struck through, or hidden by the page itself. aria-hidden only hides from screen readers, so it does not count. */
function isHidden(name, attrs) {
  if (STRUCK.has(name)) return true;
  for (const [, key, a, b, c] of attrs.matchAll(/([^\s"'>/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+)))?/g)) {
    const k = key.toLowerCase();
    if (k === "hidden") return true;
    const value = a ?? b ?? c ?? "";
    if (k === "style" && HIDING_STYLE.test(value)) return true;
    if (k === "class") {
      const names = value.split(/\s+/);
      if (names.includes("line-through") || (names.includes("hidden") && !names.some((n) => SHOWN_AGAIN.test(n)))) return true;
    }
  }
  return false;
}

/**
 * The page without comments, scripts and styles (`all`), and also without struck-through or hidden parts (`shown`).
 * A script, style, comment or tag cut off before its end takes the rest with it: half a page proves nothing.
 */
export function readableHtml(html) {
  const src = String(html);
  const shown = [];
  const all = [];
  let skip = null; // inside svg or template: { name, depth }
  let hid = null; // inside a hidden element: { name, depth }
  const put = (s) => {
    if (skip) return;
    all.push(s);
    if (!hid) shown.push(s);
  };
  // A "<letter" left in the text is a tag that never closed.
  const text = (s) => put(s.replace(/<(?=[a-zA-Z!/])[\s\S]*$/, " "));
  const re = new RegExp(MARKUP);
  let pos = 0;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    text(src.slice(pos, m.index));
    pos = re.lastIndex;
    if (m[0] === "<!--") {
      const end = src.indexOf("-->", pos);
      pos = re.lastIndex = end < 0 ? src.length : end + 3;
      put(" ");
      continue;
    }
    if (m[2] === undefined) { put(" "); continue; }
    const close = m[1] === "/";
    const name = m[2].toLowerCase();
    if (!close && RAW_TEXT.has(name)) {
      const end = new RegExp(`</${name}(?=[\\s/>])[^>]*>`, "gi");
      end.lastIndex = pos;
      pos = re.lastIndex = end.exec(src) ? end.lastIndex : src.length;
      put(" ");
      continue;
    }
    if (skip) {
      if (name === skip.name) skip.depth += close ? -1 : 1;
      if (skip.depth === 0) skip = null;
      continue;
    }
    if (!close && NOT_TEXT.has(name)) {
      put(" ");
      if (!m[3].endsWith("/")) skip = { name, depth: 1 };
      continue;
    }
    // Attributes are dropped here: a ">" inside one would otherwise leave its words in the text.
    const tag = `<${m[1]}${name}>`;
    if (hid) {
      all.push(tag);
      if (name === hid.name) hid.depth += close ? -1 : 1;
      if (hid.depth === 0) { hid = null; shown.push(" "); }
      continue;
    }
    if (!close && !VOID.has(name) && isHidden(name, m[3])) {
      all.push(tag);
      shown.push(" ");
      hid = { name, depth: 1 };
      continue;
    }
    put(tag);
  }
  text(src.slice(pos));
  return { shown: shown.join(""), all: all.join("") };
}

const visible = (html) => normalise(decodeEntities(html.replace(/<[^>]*>/g, " ")));

/**
 * The readable text of an HTML page, twice (every tag as a space; inline tags as nothing). `withHidden` also holds what
 * is struck through or hidden, and `source` is the page's code with script escapes undone: both only serve to tell "the
 * words are gone" from "the words are there, but a reader is not shown them".
 */
export function htmlTexts(html) {
  const { shown, all } = readableHtml(html);
  const unescaped = String(html)
    .replace(/\\u([0-9a-f]{4})/gi, (_, h) => String.fromCharCode(parseInt(h, 16)))
    .replace(/\\[nrt]/g, " ")
    .replace(/\\(["'/])/g, "$1")
    .replace(/<[^<>]*>/g, " ");
  return {
    spaced: visible(shown.replace(MID_WORD, "")),
    joined: visible(shown.replace(INLINE_TAG, "")),
    withHidden: visible(all.replace(INLINE_TAG, "")),
    source: normalise(decodeEntities(unescaped)),
  };
}

/** A plain text file has no tags to take out: what looks like a tag is part of the words. */
export function plainTexts(text) {
  const t = normalise(text);
  return { spaced: t, joined: t, withHidden: t, source: t };
}
