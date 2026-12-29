import assert from "node:assert/strict";
import { test } from "node:test";
import { makeFetcher } from "../lib/fetch.mjs";
import { parseRobots } from "../lib/robots.mjs";
import { fakeWeb, html } from "./web.mjs";

const CONTACT = "https://writer.test/contact";
const A = "https://a.test/page";
const fetcher = (web, more = {}) => makeFetcher({ contact: CONTACT, fetchImpl: web.fetchImpl, sleep: web.sleep, clock: web.clock, ...more });

test("the user agent names the program and the user's contact page, not a browser", async () => {
  const web = fakeWeb({ [A]: html("x") });
  await fetcher(web)(A);
  assert.equal(web.calls.length, 2);
  for (const c of web.calls) {
    assert.equal(c.init.headers["User-Agent"], `quote-checker/1.0 (+${CONTACT})`);
    assert.equal(c.init.redirect, "manual");
    assert.ok(c.init.signal instanceof AbortSignal);
  }
  assert.throws(() => makeFetcher({}), /contact/);
});

test("requests to one host are spaced; another host is not kept waiting", async () => {
  const web = fakeWeb({ [A]: html("x"), "https://a.test/two": html("x"), "https://b.test/": html("x") });
  const get = fetcher(web, { delayMs: 3000 });
  await get(A);
  await get("https://b.test/");
  await get("https://a.test/two");
  assert.deepEqual(web.calls.map((c) => [c.url, c.at]), [
    ["https://a.test/robots.txt", 0],
    [A, 3000],
    ["https://b.test/robots.txt", 3000],
    ["https://b.test/", 6000],
    ["https://a.test/two", 6000],
  ]);
});

test("robots.txt is read once per site and a disallowed page is not asked for", async () => {
  const web = fakeWeb({ "https://a.test/robots.txt": { body: "User-agent: *\nDisallow: /private\n", type: "text/plain" }, [A]: html("x") });
  const get = fetcher(web);
  assert.equal((await get("https://a.test/private/x")).code, "robots.txt disallows");
  assert.equal((await get(A)).ok, true);
  assert.deepEqual(web.pages(), [A]);
  assert.equal(web.calls.length, 2);
});

test("a robots.txt that fails or says 'too many requests' stops the whole site", async () => {
  for (const robots of [{ status: 503 }, { status: 429 }, new Error("offline")]) {
    const web = fakeWeb({ "https://a.test/robots.txt": robots, [A]: html("x") });
    const got = await fetcher(web)(A);
    assert.equal(got.code, "robots.txt unavailable");
    assert.deepEqual(web.pages(), []);
  }
});

test("a redirect is followed only after the new site's robots.txt", async () => {
  const web = fakeWeb({
    [A]: { status: 301, location: "https://b.test/moved?s=1" },
    "https://b.test/robots.txt": "User-agent: quote-checker\nDisallow: /moved\n",
  });
  const got = await fetcher(web)(A);
  assert.equal(got.ok, false);
  assert.equal(got.code, "robots.txt disallows, now at https://b.test/moved");
  assert.match(got.reason, /lands on https:\/\/b\.test\/moved\?s=1/);
  assert.deepEqual(web.pages(), [A]);
});

test("endless redirects end", async () => {
  const web = fakeWeb({ [A]: { status: 302, location: A } });
  assert.match((await fetcher(web)(A)).code, /^too many redirects/);
  assert.equal(web.pages().length, 6);
});

test("Crawl-delay is obeyed, and a very long one means the site is not asked", async () => {
  const slow = fakeWeb({ "https://a.test/robots.txt": "User-agent: *\nCrawl-delay: 10\n", [A]: html("x"), "https://a.test/two": html("x") });
  const get = fetcher(slow);
  await get(A);
  await get("https://a.test/two");
  assert.deepEqual(slow.waits, [10_000, 10_000]);

  const never = fakeWeb({ "https://a.test/robots.txt": "User-agent: *\nCrawl-delay: 3600\n" });
  assert.equal((await fetcher(never)(A)).code, "robots.txt asks for a long wait");
  assert.deepEqual(never.pages(), []);
});

test("after 'too many requests' the host is left alone for the run", async () => {
  const web = fakeWeb({ [A]: { status: 429 } });
  const get = fetcher(web);
  assert.equal((await get(A)).code, "HTTP 429");
  assert.equal((await get("https://a.test/two")).code, "asked to slow down");
  assert.deepEqual(web.pages(), [A]);
});

test("errors, other file types, PDFs and large pages are not read", async () => {
  const cases = [
    [{ status: 404 }, "HTTP 404"],
    [{ status: 403 }, "HTTP 403"],
    [{ body: "%PDF-1.7", type: "application/pdf" }, "not a web page"],
    [{ body: "%PDF-1.7", type: "text/plain" }, "not a web page"],
    [{ body: "x".repeat(101) }, "too large"],
  ];
  for (const [answer, code] of cases) {
    const web = fakeWeb({ [A]: answer });
    const got = await fetcher(web, { maxBytes: 100 })(A);
    assert.equal(got.code, code);
    assert.equal(got.ok, false);
    assert.equal(got.noAnswer, undefined);
  }
});

test("a server that does not answer in time is given up on", async () => {
  const web = fakeWeb({});
  const hanging = (url, init) => {
    if (url.endsWith("/robots.txt")) return web.fetchImpl(url, init);
    return new Promise((_, reject) => {
      const keepAlive = setTimeout(() => {}, 5000);
      init.signal.addEventListener("abort", () => { clearTimeout(keepAlive); reject(init.signal.reason); });
    });
  };
  const got = await fetcher(web, { fetchImpl: hanging, timeoutMs: 20 })(A);
  assert.equal(got.code, "timeout");
  assert.equal(got.noAnswer, true);
});

test("robots rules: own group before '*', longest rule wins, wildcards and end marks", () => {
  const txt = "User-agent: *\nDisallow: /\n\nUser-agent: Quote-Checker\nDisallow: /a\nAllow: /a/open\nDisallow: /*.pdf$\nDisallow: /caf\u00e9\n";
  const r = parseRobots(txt, "quote-checker");
  assert.equal(r.allows("/other"), true);
  assert.equal(r.allows("/a/closed"), false);
  assert.equal(r.allows("/a/open/1"), true);
  assert.equal(r.allows("/x/y.pdf"), false);
  assert.equal(r.allows("/x/y.pdf?z"), true);
  assert.equal(r.allows("/caf%c3%a9"), false);
  assert.equal(parseRobots(txt, "another").allows("/other"), false);
  // A group for some other program whose name is only part of ours is not ours.
  assert.equal(parseRobots("User-agent: check\nDisallow:\n\nUser-agent: *\nDisallow: /\n", "quote-checker").allows("/x"), false);
  const many = parseRobots(`User-agent: *\nDisallow: /${"*a".repeat(40)}b$\n`, "quote-checker");
  assert.equal(many.allows(`/${"a".repeat(5000)}`), true);
});
