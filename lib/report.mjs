// What is new since the last run, the report, and the state file.

import { createHash } from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const HEADINGS = [["not-found", "Not found"], ["partly", "Found in part"], ["unreadable", "Could not read"], ["found", "Found"]];

// Page text reaches the terminal and the report, so control and direction-changing characters are taken out.
export const clean = (s) => String(s).replace(/[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+/g, " ");
const short = (s, n = 200) => (s.length > n ? `${s.slice(0, n - 3)}...` : s);

export const itemHash = (item) => createHash("sha256").update(JSON.stringify([item.quote, item.url])).digest("hex").slice(0, 16);

/** A missing file is a first run (null). A file that cannot be understood THROWS, so it is never silently written over. */
export function loadState(file) {
  if (!fs.existsSync(file)) return null;
  const state = JSON.parse(fs.readFileSync(file, "utf8"));
  if (!state || state.version !== 1 || typeof state.quotes !== "object" || state.quotes === null) {
    throw new Error(`${file} is not a state file of this program`);
  }
  return state;
}

export function saveState(file, state) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  fs.writeFileSync(tmp, JSON.stringify(state, null, 2) + "\n");
  fs.renameSync(tmp, file);
}

/**
 * Marks each result "new" (not seen before, or the quote or address was edited), "changed" (another answer or reason) or
 * "same", and returns the state to keep: one entry for each quote now in the list.
 */
export function compare(results, state, now) {
  const day = now.toISOString().slice(0, 10);
  const before = state?.quotes ?? {};
  const entries = [];
  const out = results.map((r) => {
    const hash = itemHash(r);
    const old = Object.hasOwn(before, r.id) && before[r.id].hash === hash ? before[r.id] : null;
    const change = !old ? "new" : old.status !== r.status || old.code !== r.code ? "changed" : "same";
    const since = change === "same" ? old.since : day;
    const lastFound = r.status === "found" ? day : (old?.lastFound ?? null);
    entries.push([r.id, { hash, status: r.status, code: r.code, since, lastFound }]);
    return { ...r, change, was: old?.status ?? null, since, lastFound };
  });
  return { results: out, state: { version: 1, updatedAt: now.toISOString(), quotes: Object.fromEntries(entries) } };
}

function entry(r) {
  const tag = r.change === "same" ? `since ${r.since}` : r.change === "new" ? "new" : `changed, was ${HEADINGS.find(([s]) => s === r.was)?.[1].toLowerCase() ?? r.was}`;
  const lines = [`- **${clean(r.id)}** (${tag})`, `  - quote: ${clean(short(r.quote))}`, `  - page: <${clean(r.url)}>`];
  if (r.reason) lines.push(`  - note: ${clean(r.reason)}`);
  if (r.readOn) lines.push(`  - you read it on: ${r.readOn}`);
  if (r.status !== "found" && r.lastFound) lines.push(`  - this program last found it on: ${r.lastFound}`);
  return lines.join("\n");
}

/** The report. Only news is listed, unless `all` is set. */
export function renderReport({ results, now, agent, firstRun, all = false }) {
  const count = (status, list = results) => list.filter((r) => r.status === status).length;
  const news = results.filter((r) => r.change !== "same");
  const quiet = results.filter((r) => r.change === "same");
  const problems = quiet.filter((r) => r.status !== "found").length;
  const listed = all ? results : news;
  const L = [
    `# Quote check, ${now.toISOString().slice(0, 16).replace("T", " ")} UTC`, "",
    `Quotes: ${results.length}. Found: ${count("found")}. Not found: ${count("not-found")}. Found in part: ${count("partly")}. Could not read: ${count("unreadable")}.`, "",
    firstRun ? "First run: everything is new." : news.length ? `New or changed since the last run: ${news.length}.` : "Nothing new since the last run.",
  ];
  if (!all && quiet.length) L.push("", `Not listed because nothing changed: ${quiet.length}. Of these, not found, found in part or unread: ${problems}. Run with --all to list them.`);
  for (const [status, heading] of HEADINGS) {
    const rows = listed.filter((r) => r.status === status);
    if (rows.length === 0) continue;
    L.push("", `## ${heading} (${rows.length})`, "", ...rows.map(entry));
  }
  L.push("", "\"Found\" means the words are on the page, not that the text around them is unchanged.", `Pages were asked for as: ${clean(agent)}`);
  return L.join("\n") + "\n";
}
