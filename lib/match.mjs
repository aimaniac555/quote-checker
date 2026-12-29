// One quote against one fetched page. No network, no disk.

import { normalise } from "./text.mjs";

/** Under this much readable text, a missing quote says nothing about the page: it is "could not read". */
export const MIN_TEXT = 1500;

const CHALLENGE = /captcha|are you a robot|verify you are (a )?human|access denied|just a moment|checking your browser|enable javascript and cookies|attention required|request blocked/i;
// Some sites answer a program with "200 OK" and an apology. Only asked of a short page that lacks the quote.
const ERROR_PAGE = /an error has occurred|something went wrong|temporarily unavailable|service unavailable|page (could )?not (be )?found|we(?:'| a)re sorry/i;

const WORD_END = /[\p{L}\p{N}]$/u;
const WORD_START = /^[\p{L}\p{N}]/u;

/** Is text[from..to), standing for `needle`, made of whole words and whole numbers? */
function whole(text, from, to, needle) {
  const before = text.slice(Math.max(0, from - 6), from);
  const after = text.slice(to, to + 2);
  if (WORD_START.test(needle) && (WORD_END.test(before) || /\b(non|un|in|dis)-$/i.test(before) || (/^\d/.test(needle) && /\d[.,]$/.test(before)))) return false;
  return !(WORD_END.test(needle) && (WORD_START.test(after) || (/\d$/.test(needle) && /^[.,]\d/.test(after))));
}

/** Where `needle` first stands in `text` as whole words, at or after `start`; -1 when it does not. */
function find(text, needle, start = 0) {
  for (let i = text.indexOf(needle, start); i >= 0; i = text.indexOf(needle, i + 1)) {
    if (whole(text, i, i + needle.length, needle)) return i;
  }
  return -1;
}

const holds = (text, needle) => find(text, needle) >= 0;

/** Are all the pieces there, one after another, without overlapping? */
function inOrder(text, pieces) {
  let at = 0;
  for (const piece of pieces) {
    const i = find(text, piece, at);
    if (i < 0) return false;
    at = i + piece.length;
  }
  return true;
}

/** The pieces of a quote cut with "..." (also "[...]" and the one-character ellipsis). */
export function piecesOf(quote) {
  return String(quote)
    .split(/\[\s*(?:\.{3,}|\u2026)\s*\]|\.{3,}|\u2026/)
    .map(normalise)
    .filter((p) => /[\p{L}\p{N}]/u.test(p));
}

// Numbers in an error message (ids, times) change on every visit, so they are masked.
const masked = (s) => s.replace(/\d+/g, "#").trim();
// The query of a landing address often carries a session number, so it is left out.
export const landing = (url) => { const u = new URL(url); return `${u.origin}${u.pathname}`; };

const shorten = (s) => (s.length > 60 ? `${s.slice(0, 57)}...` : s);

/**
 * `fetched` is {ok:false, code, reason} or {ok:true, spaced, joined, withHidden, source, finalUrl?}.
 * `code` names the outcome: any change of code is news.
 * @returns {{status:"found"|"partly"|"not-found"|"unreadable", code:string, reason?:string}}
 */
export function judge(quote, fetched, { minText = MIN_TEXT } = {}) {
  if (!fetched.ok) return { status: "unreadable", code: fetched.code, reason: fetched.reason };
  const moved = fetched.finalUrl ? `the link now lands on ${fetched.finalUrl}` : "";
  const no = (status, code, reason) => ({
    status,
    code: fetched.finalUrl ? `${code}, now at ${landing(fetched.finalUrl)}` : code,
    reason: [reason, moved].filter(Boolean).join("; "),
  });
  const found = (note) => {
    const reason = [note, moved].filter(Boolean).join("; ");
    return { status: "found", code: "found", ...(reason ? { reason } : {}) };
  };

  const asWritten = normalise(quote);
  const pieces = piecesOf(quote);
  const readable = [fetched.spaced, fetched.joined];
  if (readable.some((t) => holds(t, asWritten))) return found("");
  const cut = pieces.length > 1 || pieces[0] !== asWritten;
  if (cut && readable.some((t) => inOrder(t, pieces))) {
    return found(`cut with "...": ${pieces.length === 1 ? "the piece is there" : "the pieces are there in this order"}; what was left out was not compared`);
  }

  const text = fetched.spaced;
  const check = (text.length < 3000 ? text : text.slice(0, 1500)).match(CHALLENGE);
  if (check) {
    const said = masked(check[0].toLowerCase());
    return no("unreadable", `bot check: "${said}"`, `looks like a bot check or an access-denied page ("${said}")`);
  }
  const error = text.length < 3000 ? text.match(ERROR_PAGE) : null;
  if (error) {
    const said = masked(text.slice(error.index, error.index + 100).split(/(?<=[.!?]) /)[0]);
    return no("unreadable", `error page: "${said}"`, `the site sent an error page instead of the page: "${said}"`);
  }
  if (text.length < minText) {
    const start = masked(text.slice(0, 80));
    return no("unreadable", `thin page, about ${Math.round(text.length / 100) * 100} characters: "${start}"`,
      `almost no readable text (${text.length} characters, beginning "${start}"): it may need JavaScript, or be blocked; --min-text lowers the limit for pages that really are short`);
  }

  const present = pieces.filter((p) => readable.some((t) => holds(t, p)));
  const partly = pieces.length > 1 && present.length > 0;
  if (inOrder(fetched.withHidden, pieces)) {
    return no(partly ? "partly" : "not-found", "hidden text", "some or all of it is only in struck-through or hidden text on the page: withdrawn, or behind a tab");
  }
  if (inOrder(fetched.source, pieces)) return no("unreadable", "in code only", "the words are in the page's code but not in its readable text: it needs JavaScript or a person");
  if (!partly) return no("not-found", "not found", "");
  const missing = pieces.filter((p) => !present.includes(p));
  if (missing.length === 0) return no("partly", "out of order", "every piece is on the page, but not in the order you quoted them");
  return no("partly", `missing: ${missing.join(" | ")}`, `${present.length} of ${pieces.length} pieces found; missing: ${missing.map((p) => `"${shorten(p)}"`).join(", ")}`);
}
