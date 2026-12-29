import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { contactUrl, readList, run } from "../lib/run.mjs";
import { fakeWeb, html } from "./web.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CONTACT = "https://writer.test/contact";
const A = "https://a.test/page";
const QUOTE = "We keep your files for a year.";
const LIST = [{ id: "files", quote: QUOTE, url: `${A}#keep`, readOn: "2026-01-15" }, { id: "again", quote: "set out in full", url: A }];

function folder(t, list = LIST) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "quote-checker-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  const file = path.join(dir, "quotes.json");
  fs.writeFileSync(file, JSON.stringify(list));
  return { dir, file, state: path.join(dir, "quotes.state.json"), reports: path.join(dir, "reports") };
}

async function check(f, web, { day = 1, args = ["--contact", CONTACT], env = {} } = {}) {
  let out = "";
  let err = "";
  const code = await run([f.file, ...args], {
    env, now: new Date(Date.UTC(2026, 0, day)), out: (s) => { out += s; }, err: (s) => { err += `${s}\n`; },
    fetchImpl: web.fetchImpl, sleep: web.sleep, clock: web.clock,
  });
  return { code, out, err };
}

test("without the user's own contact page nothing is asked for", async (t) => {
  const f = folder(t);
  const web = fakeWeb({});
  for (const args of [[], ["--contact", "https://example.com/contact"], ["--contact", "https://your-site.example/contact"],
    ["--contact", "http://localhost/me"], ["--contact", "me"]]) {
    const got = await check(f, web, { args });
    assert.equal(got.code, 2, args.join(" "));
  }
  assert.equal(web.calls.length, 0);
  assert.equal(fs.existsSync(f.state), false);
  assert.equal(contactUrl("https://writer.test/a(b)"), null);
  assert.equal(contactUrl(CONTACT), CONTACT);
});

test("the contact page may come from the environment", async (t) => {
  const f = folder(t);
  const web = fakeWeb({ [A]: html(`<p>${QUOTE}</p>`) });
  const got = await check(f, web, { args: [], env: { QUOTE_CHECKER_CONTACT: CONTACT } });
  assert.equal(got.code, 0);
  assert.match(web.calls[0].init.headers["User-Agent"], /\(\+https:\/\/writer\.test\/contact\)$/);
});

test("a page is read once, the report is printed and saved, and only news is shown afterwards", async (t) => {
  const f = folder(t);
  const there = fakeWeb({ [A]: html(`<p>${QUOTE}</p>`) });
  const first = await check(f, there, { day: 1 });
  assert.equal(first.code, 0);
  assert.deepEqual(there.pages(), [A]);
  assert.match(first.out, /Found: 2\. Not found: 0\. Found in part: 0\. Could not read: 0\./);
  assert.match(first.out, /\*\*files\*\* \(new\)/);
  assert.match(first.out, /you read it on: 2026-01-15/);
  const saved = fs.readdirSync(f.reports);
  assert.equal(saved.length, 1);
  assert.equal(fs.readFileSync(path.join(f.reports, saved[0]), "utf8"), first.out);

  const second = await check(f, there, { day: 2 });
  assert.equal(second.code, 0);
  assert.match(second.out, /Nothing new since the last run\./);
  assert.doesNotMatch(second.out, /\*\*files\*\*/);

  const gone = fakeWeb({ [A]: html("<p>We keep your files for a month.</p>") });
  const third = await check(f, gone, { day: 3 });
  assert.equal(third.code, 1);
  assert.match(third.out, /## Not found \(1\)/);
  assert.match(third.out, /\*\*files\*\* \(changed, was found\)/);
  assert.match(third.out, /last found it on: 2026-01-02/);
  assert.doesNotMatch(third.out, /\*\*again\*\*/);

  const fourth = await check(f, gone, { day: 4 });
  assert.equal(fourth.code, 0);
  assert.match(fourth.out, /Nothing new[\s\S]*found in part or unread: 1\./);

  const all = await check(f, gone, { day: 5, args: ["--contact", CONTACT, "--all"] });
  assert.match(all.out, /\*\*files\*\* \(since 2026-01-03\)/);
  assert.match(all.out, /\*\*again\*\* \(since 2026-01-01\)/);
});

test("another reason, or an edited quote, is news again", async (t) => {
  const f = folder(t, [LIST[0]]);
  await check(f, fakeWeb({ [A]: { status: 403 } }), { day: 1 });
  const other = await check(f, fakeWeb({ [A]: { status: 404 } }), { day: 2 });
  assert.equal(other.code, 1);
  assert.match(other.out, /changed, was could not read[\s\S]*HTTP 404/);

  fs.writeFileSync(f.file, JSON.stringify([{ ...LIST[0], quote: "Another sentence altogether." }]));
  const edited = await check(f, fakeWeb({ [A]: { status: 404 } }), { day: 3 });
  assert.match(edited.out, /\*\*files\*\* \(new\)/);
});

test("when no server answers, the state is left as it was", async (t) => {
  const f = folder(t);
  await check(f, fakeWeb({ [A]: html(`<p>${QUOTE}</p>`) }), { day: 1 });
  const before = fs.readFileSync(f.state, "utf8");
  const off = fakeWeb({ "https://a.test/robots.txt": new Error("offline") });
  const got = await check(f, off, { day: 2 });
  assert.equal(got.code, 3);
  assert.match(got.out, /Could not read: 2\./);
  assert.equal(fs.readFileSync(f.state, "utf8"), before);
});

test("a state file that cannot be understood is never written over", async (t) => {
  const f = folder(t);
  fs.writeFileSync(f.state, "{ broken");
  const web = fakeWeb({});
  assert.equal((await check(f, web)).code, 3);
  assert.equal(fs.readFileSync(f.state, "utf8"), "{ broken");
  assert.equal(web.calls.length, 0);
});

test("control characters from a list or a page do not reach the screen", async (t) => {
  const f = folder(t, [{ id: "a\u001b[31m", quote: "gone \u202e words", url: A }]);
  const got = await check(f, fakeWeb({ [A]: html("<p>x</p>") }));
  assert.doesNotMatch(got.out, /[\u001b\u202e]/);
});

test("a bad list or bad option stops the run before any request", async (t) => {
  const bad = [
    [], {}, [{ id: "a", quote: "b" }], [LIST[0], LIST[0]], [{ id: "a", quote: "b", url: "ftp://a.test/" }],
    [{ id: "a", quote: "b", url: "https://u:p@a.test/" }], [{ ...LIST[0], readOn: "15/01/2026" }], [{ id: "a", quote: "...", url: A }],
  ];
  for (const list of bad) assert.throws(() => readList(JSON.stringify(list)), Error, JSON.stringify(list));
  assert.equal(readList(`\ufeff${JSON.stringify(LIST)}`).length, 2);
  const f = folder(t);
  const web = fakeWeb({});
  assert.equal((await check(f, web, { args: ["--contact", CONTACT, "--delay", "10"] })).code, 2);
  assert.equal((await check(f, web, { args: ["--contact", CONTACT, "--user-agent", "Mozilla"] })).code, 2);
  assert.equal(web.calls.length, 0);
});

test("the example list is a list this program accepts", () => {
  const list = readList(fs.readFileSync(path.join(HERE, "..", "quotes.example.json"), "utf8"));
  assert.ok(list.length >= 3);
});
