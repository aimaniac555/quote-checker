import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeBody } from "../lib/fetch.mjs";
import { judge, piecesOf } from "../lib/match.mjs";
import { decodeEntities, htmlTexts, normalise, plainTexts } from "../lib/text.mjs";

const FILLER = "These are the terms of the service, set out in full for every customer. ".repeat(30);
const page = (body) => ({ ok: true, ...htmlTexts(`<html><head><title>Terms</title></head><body><p>${FILLER}</p>${body}</body></html>`) });
const status = (quote, body) => judge(quote, page(body)).status;

test("the words are found across quote marks, dashes, line breaks and inline tags", () => {
  assert.equal(status("We don't sell your data - ever.", "<p>We don&rsquo;t <b>sell</b>\n your <a href='/x'>data</a> &ndash; ever.</p>"), "found");
  assert.equal(status("un-split word", "<p>un-split w<em>or</em>d</p>"), "found");
});

test("capitals and words must be the same, and the match is whole words", () => {
  assert.equal(status("Available from May", "<p>Unavailable from May</p>"), "not-found");
  assert.equal(status("available from May", "<p>Unavailable from May</p>"), "not-found");
  assert.equal(status("costs 10 pounds", "<p>It costs 110 pounds</p>"), "not-found");
  assert.equal(status("We keep data", "<p>we keep data</p>"), "not-found");
});

test("named and numbered entities become their characters", () => {
  assert.equal(decodeEntities("&pound; &Eacute;t&eacute; &yuml; &nbsp;&divide;"), "\u00a3 \u00c9t\u00e9 \u00ff \u00a0\u00f7");
  assert.equal(decodeEntities("it&#146;s &#x2019; &unknown;"), "it\u2019s \u2019 &unknown;");
  assert.equal(status("the caf\u00e9 is open", "<p>the caf&eacute; is open</p>"), "found");
  assert.equal(normalise("cafe\u0301"), "caf\u00e9");
});

test("an old character set is read as such", () => {
  const bytes = Buffer.from([0x69, 0x74, 0x92, 0x73, 0x20, 0xa3, 0x35]);
  assert.equal(decodeBody(bytes, "text/html; charset=windows-1252"), "it\u2019s \u00a35");
  assert.equal(decodeBody(bytes, "text/html; charset=iso-8859-1"), "it\u2019s \u00a35");
  assert.equal(decodeBody(Buffer.from("<meta charset=\"windows-1252\">\xa3", "latin1"), "text/html").endsWith("\u00a3"), true);
  assert.equal(decodeBody(Buffer.from("\u00a35"), "text/html; charset=no-such-set"), "\u00a35");
});

test("a quote cut with dots is found only when every piece is there in order", () => {
  const body = "<p>We will keep your files for a year and then delete them for good.</p>";
  const all = judge("We will keep your files ... delete them for good", page(body));
  assert.equal(all.status, "found");
  assert.match(all.reason, /not compared/);
  assert.equal(status("We will keep [\u2026] delete them", body), "found");
  assert.equal(status("We will keep your files\u2026", body), "found");

  const some = judge("We will keep your files ... sell them to others", page(body));
  assert.equal(some.status, "partly");
  assert.match(some.reason, /1 of 2 pieces found; missing: "sell them to others"/);

  const swapped = judge("delete them for good ... We will keep your files", page(body));
  assert.equal(swapped.status, "partly");
  assert.equal(swapped.code, "out of order");

  assert.equal(status("nothing here ... nor here", body), "not-found");
  assert.deepEqual(piecesOf("a b [...] c d... ."), ["a b", "c d"]);
});

test("one place on the page cannot serve two pieces", () => {
  assert.equal(status("keep your files ... your files", "<p>We keep your files.</p>"), "partly");
});

test("dots that the page itself has are matched as written", () => {
  assert.equal(judge("Wait... and see", page("<p>Wait... and see</p>")).reason, undefined);
});

test("struck-through, hidden and commented words are not found", () => {
  const quote = "free for all members";
  for (const body of [`<del>${quote}</del>`, `<div hidden><p>${quote}</p></div>`, `<p style="display: none">${quote}</p>`, `<p class="hidden">${quote}</p>`]) {
    const got = judge(quote, page(body));
    assert.equal(got.status, "not-found", body);
    assert.equal(got.code, "hidden text", body);
  }
  assert.equal(status(quote, `<p class="hidden md:block">${quote}</p>`), "found");
  assert.equal(status(quote, `<!-- ${quote} -->`), "not-found");
  assert.equal(judge(`members get ... ${quote}`, page(`<p>members get</p><s>${quote}</s>`)).status, "partly");
});

test("words only in a script are 'could not read', not 'not found'", () => {
  const got = judge("loaded later by script", page('<script>var a = "loaded later by script";</script>'));
  assert.equal(got.status, "unreadable");
  assert.equal(got.code, "in code only");
});

test("a thin page, a bot check and an error page are 'could not read' when the words are missing", () => {
  const short = (body) => judge("the words", { ok: true, ...htmlTexts(body) });
  assert.match(short("<p>Loading</p>").code, /^thin page/);
  assert.match(short("<h1>Just a moment</h1>").code, /^bot check/);
  assert.match(short("<p>Something went wrong. Reference 12345.</p>").code, /^error page/);
  for (const body of ["<p>Loading</p>", "<h1>Just a moment</h1>"]) assert.equal(short(body).status, "unreadable");
  // Words that are there are found, however short the page.
  assert.equal(short("<p>the words</p>").status, "found");
  assert.equal(judge("the words", { ok: true, ...htmlTexts("<p>Short.</p>") }, { minText: 0 }).status, "not-found");
});

test("a plain text file keeps what looks like a tag", () => {
  const text = { ok: true, ...plainTexts(`${FILLER}\nUse the <output>\n   element.`) };
  assert.equal(judge("Use the <output> element.", text).status, "found");
});
