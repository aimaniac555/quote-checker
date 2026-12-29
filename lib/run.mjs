// The run itself: check the arguments and the list, read each page once, report, keep state.
// Exit codes: 0 = nothing new needs a look, 1 = a new or changed quote is not plainly found, 2 = bad arguments, list or
// contact address, 3 = the run failed (state file unreadable, or no server answered at all).

import fs from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { DELAY_MS, MIN_DELAY_MS, TIMEOUT_MS, makeFetcher, userAgent } from "./fetch.mjs";
import { MIN_TEXT, judge, piecesOf } from "./match.mjs";
import { clean, compare, loadState, renderReport, saveState } from "./report.mjs";

export const USAGE = `usage: node check.mjs <quotes.json> --contact <url of your contact page>
  --contact <url>   required (or set QUOTE_CHECKER_CONTACT); goes into the user agent
  --state <file>    default: <quotes>.state.json beside the list
  --reports <dir>   default: reports/ beside the list
  --all             list every quote in the report, not only the news
  --delay <ms>      wait between requests to one host (default ${DELAY_MS}, at least ${MIN_DELAY_MS})
  --timeout <ms>    time limit for one request (default ${TIMEOUT_MS})
  --min-text <n>    a page with fewer readable characters is "could not read" (default ${MIN_TEXT})`;

/** The contact address as it goes into the user agent, or null when it cannot be somebody's own page. */
export function contactUrl(value) {
  let u;
  try { u = new URL(value); } catch { return null; }
  if ((u.protocol !== "https:" && u.protocol !== "http:") || u.username || u.password) return null;
  const host = u.hostname.replace(/\.$/, "").toLowerCase();
  // Names reserved for examples and for this machine reach nobody.
  if (!host.includes(".") || /(^|\.)(example\.(com|net|org)|example|localhost|invalid)$/.test(host)) return null;
  // Brackets and spaces would break the user agent line.
  if (/[()\s]/.test(u.href)) return null;
  return u.href;
}

/** Throws with a plain message when the list is not one this program can check. */
export function readList(text) {
  const list = JSON.parse(text.replace(/^\ufeff/, ""));
  if (!Array.isArray(list) || list.length === 0) throw new Error("the list must be a JSON array with at least one quote");
  const ids = new Set();
  return list.map((r, i) => {
    const bad = (why) => new Error(`entry ${i + 1}${typeof r?.id === "string" ? ` (${r.id})` : ""}: ${why}`);
    for (const key of ["id", "quote", "url"]) if (typeof r?.[key] !== "string" || !r[key].trim()) throw bad(`"${key}" is missing`);
    if (ids.has(r.id)) throw bad("this id is used twice");
    ids.add(r.id);
    let url;
    try { url = new URL(r.url); } catch { throw bad("\"url\" is not a web address"); }
    if (url.protocol !== "https:" && url.protocol !== "http:") throw bad("\"url\" must start with https:// or http://");
    if (url.username || url.password) throw bad("\"url\" must not hold a user name or password");
    if (r.readOn !== undefined && !/^\d{4}-\d{2}-\d{2}$/.test(r.readOn)) throw bad("\"readOn\" must be written YYYY-MM-DD");
    if (piecesOf(r.quote).length === 0) throw bad("\"quote\" holds no words");
    return { id: r.id, quote: r.quote, url: r.url, ...(r.readOn ? { readOn: r.readOn } : {}) };
  });
}

const number = (value, fallback, min) => {
  if (value === undefined) return fallback;
  return /^\d{1,7}$/.test(value) && Number(value) >= min ? Number(value) : null;
};

/** `fetchImpl`, `sleep` and `clock` are there so that tests run without a network. */
export async function run(argv, {
  env = process.env, now = new Date(), out = (s) => process.stdout.write(s), err = console.error, fetchImpl, sleep, clock,
} = {}) {
  let values;
  let positionals;
  try {
    ({ values, positionals } = parseArgs({
      args: argv, strict: true, allowPositionals: true,
      options: {
        contact: { type: "string" }, state: { type: "string" }, reports: { type: "string" }, all: { type: "boolean", default: false },
        delay: { type: "string" }, timeout: { type: "string" }, "min-text": { type: "string" }, help: { type: "boolean", default: false },
      },
    }));
  } catch (e) {
    err(`${e.message}\n${USAGE}`);
    return 2;
  }
  if (values.help) { out(`${USAGE}\n`); return 0; }
  if (positionals.length !== 1) { err(USAGE); return 2; }
  const delayMs = number(values.delay, DELAY_MS, MIN_DELAY_MS);
  const timeoutMs = number(values.timeout, TIMEOUT_MS, 1);
  const minText = number(values["min-text"], MIN_TEXT, 0);
  if (delayMs === null || timeoutMs === null || minText === null) {
    err(`--delay (${MIN_DELAY_MS} or more), --timeout and --min-text take whole numbers\n${USAGE}`);
    return 2;
  }
  const given = values.contact ?? env.QUOTE_CHECKER_CONTACT;
  const contact = given ? contactUrl(given) : null;
  if (!contact) {
    err(given
      ? `"${clean(given)}" cannot be used: give the https:// address of your own contact page, not an example or a local one`
      : "not run: set your own contact page with --contact <url> or QUOTE_CHECKER_CONTACT, so that a site can reach you");
    return 2;
  }

  const listFile = path.resolve(positionals[0]);
  let items;
  try {
    items = readList(fs.readFileSync(listFile, "utf8"));
  } catch (e) {
    err(`cannot use ${positionals[0]}: ${clean(e.message)}`);
    return 2;
  }
  const stateFile = path.resolve(values.state ?? `${listFile.replace(/\.json$/i, "")}.state.json`);
  const reports = path.resolve(values.reports ?? path.join(path.dirname(listFile), "reports"));
  if (stateFile === listFile) { err("--state must not be the list itself"); return 2; }

  try {
    const state = loadState(stateFile);
    const fetchPage = makeFetcher({ contact, delayMs, timeoutMs, fetchImpl, sleep, clock });
    // A #fragment is a place on a page, not another page: each page is read once.
    const pageOf = (url) => { const u = new URL(url); u.hash = ""; return u.href; };
    const pages = new Map();
    for (const item of items) {
      const key = pageOf(item.url);
      if (!pages.has(key)) pages.set(key, await fetchPage(key));
    }
    const judged = items.map((item) => ({ ...item, ...judge(item.quote, pages.get(pageOf(item.url)), { minText }) }));
    const compared = compare(judged, state, now);
    const report = renderReport({ results: compared.results, now, agent: userAgent(contact), firstRun: state === null, all: values.all });

    fs.mkdirSync(reports, { recursive: true });
    const reportFile = path.join(reports, `report-${now.toISOString().replace(/:/g, "-").replace(".", "-")}.md`);
    fs.writeFileSync(reportFile, report);
    out(report);

    // With no server answering at all, the fault is most likely on this side: keep what was known.
    if ([...pages.values()].every((p) => !p.ok && p.noAnswer)) {
      err(`report: ${reportFile}\nno server answered, so the state was left as it was`);
      return 3;
    }
    // Last, so that nothing is marked as seen before its report exists.
    saveState(stateFile, compared.state);
    err(`report: ${reportFile}`);
    return compared.results.some((r) => r.change !== "same" && r.status !== "found") ? 1 : 0;
  } catch (e) {
    err(`the run failed: ${clean(e?.message ?? e)}`);
    return 3;
  }
}
