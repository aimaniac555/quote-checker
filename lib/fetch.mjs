// Polite fetching: one request at a time, a wait between requests to one host, robots.txt before every page and every
// redirect hop, a time limit and a size cap. It never throws: what goes wrong is {ok:false, code, reason}.

import { landing } from "./match.mjs";
import { parseRobots } from "./robots.mjs";
import { fromCp1252, htmlTexts, plainTexts } from "./text.mjs";

export const TOKEN = "quote-checker";
export const VERSION = "1.0";
export const DELAY_MS = 2000;
export const MIN_DELAY_MS = 1000;
export const TIMEOUT_MS = 20_000;
export const MAX_BYTES = 5 * 1024 * 1024;
export const ROBOTS_CAP = 500 * 1024;
export const MAX_REDIRECTS = 5;
/** A site that asks for a longer wait than this is not asked at all in this run. */
export const MAX_CRAWL_DELAY_S = 60;

export const userAgent = (contact) => `${TOKEN}/${VERSION} (+${contact})`;

/** Reads a response body up to `cap` bytes; `over` says there was more. */
async function readCapped(res, cap) {
  if (!res.body) return { over: false, bytes: Buffer.alloc(0) };
  const reader = res.body.getReader();
  const chunks = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return { over: false, bytes: Buffer.concat(chunks) };
    if (total + value.byteLength > cap) {
      await reader.cancel().catch(() => {});
      chunks.push(value.subarray(0, cap - total));
      return { over: true, bytes: Buffer.concat(chunks) };
    }
    total += value.byteLength;
    chunks.push(value);
  }
}

/** The page's own character set: from the header, else from a <meta> near the top, else UTF-8. */
export function decodeBody(bytes, contentType = "") {
  const label = contentType.match(/charset\s*=\s*["']?([\w.:-]+)/i)?.[1]
    ?? bytes.subarray(0, 2048).toString("latin1").match(/<meta[^>]+charset\s*=\s*["']?([\w.:-]+)/i)?.[1];
  let decoder;
  try { decoder = new TextDecoder(label || "utf-8"); } catch { decoder = new TextDecoder("utf-8"); }
  const text = decoder.decode(bytes);
  return decoder.encoding === "windows-1252" ? fromCp1252(text) : text;
}

const drop = (res) => res.body?.cancel().catch(() => {});

export function makeFetcher({
  contact, delayMs = DELAY_MS, timeoutMs = TIMEOUT_MS, maxBytes = MAX_BYTES,
  fetchImpl = (...args) => fetch(...args),
  sleep = (ms) => new Promise((done) => setTimeout(done, ms)),
  clock = () => performance.now(),
}) {
  if (!contact) throw new Error("a contact address is required");
  const agent = userAgent(contact);
  const lastDone = new Map(); // host -> when the last answer from it was finished
  const asked = new Map(); // host -> the wait its robots.txt asks for, in ms
  const robotsCache = new Map(); // origin -> rules, or { unavailable }
  const tired = new Set(); // hosts that answered 429 in this run

  /** One request. `use` must read or drop the body: the wait for the next one starts when it has finished. */
  async function visit(url, accept, use) {
    const last = lastDone.get(url.host);
    const wait = last === undefined ? 0 : last + Math.max(delayMs, asked.get(url.host) ?? 0) - clock();
    if (wait > 0) await sleep(wait);
    try {
      const res = await fetchImpl(url.href, {
        headers: { "User-Agent": agent, Accept: accept }, redirect: "manual", signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 429) tired.add(url.host);
      return await use(res);
    } finally {
      lastDone.set(url.host, clock());
    }
  }

  const failure = (e) => {
    if (e instanceof Error && (e.name === "TimeoutError" || e.name === "AbortError")) {
      return { code: "timeout", reason: `timed out after ${timeoutMs / 1000} s` };
    }
    const why = e?.cause?.code || (e instanceof Error ? e.message : "error");
    return { code: `request failed: ${why}`, reason: `request failed (${why})` };
  };

  async function readRobots(origin) {
    let url = new URL("/robots.txt", origin);
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        const out = await visit(url, "text/plain,*/*;q=0.5", async (res) => {
          const location = res.headers.get("location");
          if (res.status >= 300 && res.status < 400 && location) { await drop(res); return { next: new URL(location, url) }; }
          if (res.status >= 500 || res.status === 429) {
            await drop(res);
            return { unavailable: `robots.txt answered HTTP ${res.status}` };
          }
          // Any other refusal means there are no rules to follow (RFC 9309).
          if (!res.ok) { await drop(res); return parseRobots("", TOKEN); }
          const { over, bytes } = await readCapped(res, ROBOTS_CAP);
          const text = bytes.toString("utf8");
          // A cut-off last line is dropped, so half a rule is never obeyed.
          return parseRobots(over ? text.slice(0, text.lastIndexOf("\n") + 1) : text, TOKEN);
        });
        if (!out.next) return out;
        url = out.next;
        if (url.protocol !== "https:" && url.protocol !== "http:") break;
      }
      return { unavailable: "robots.txt redirects too often or to something that is not a web address" };
    } catch (e) {
      return { unavailable: `robots.txt could not be fetched (${failure(e).reason})`, noAnswer: true };
    }
  }

  return async function fetchPage(startUrl) {
    let url = new URL(startUrl);
    url.hash = "";
    const start = url.href;
    // A redirect before the failure is part of the answer.
    const no = (code, reason = code, extra = {}) => {
      const moved = url.href !== start;
      return {
        ok: false, ...extra,
        code: moved ? `${code}, now at ${landing(url)}` : code,
        reason: moved ? `${reason}; the link now lands on ${url.href}` : reason,
      };
    };
    try {
      for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
        if (url.protocol !== "https:" && url.protocol !== "http:") return no(`unsupported address ${url.protocol}`);
        if (tired.has(url.host)) return no("asked to slow down", `not asked: ${url.host} answered "too many requests" earlier in this run`);
        if (!robotsCache.has(url.origin)) robotsCache.set(url.origin, await readRobots(url.origin));
        const robots = robotsCache.get(url.origin);
        if (robots.unavailable) return no("robots.txt unavailable", `not fetched: ${robots.unavailable}`, { noAnswer: robots.noAnswer });
        if (!robots.allows(url.pathname + url.search)) return no("robots.txt disallows", "robots.txt disallows this page; not fetched");
        if (robots.crawlDelay > MAX_CRAWL_DELAY_S) {
          return no("robots.txt asks for a long wait", `not fetched: robots.txt asks for ${robots.crawlDelay} s between requests`);
        }
        asked.set(url.host, Math.max(asked.get(url.host) ?? 0, robots.crawlDelay * 1000));

        const out = await visit(url, "text/html,application/xhtml+xml;q=0.9,text/plain;q=0.8,*/*;q=0.5", async (res) => {
          const location = res.headers.get("location");
          if (res.status >= 300 && res.status < 400 && location) { await drop(res); return { next: new URL(location, url) }; }
          if (res.status < 200 || res.status >= 300) {
            await drop(res);
            const code = `HTTP ${res.status}`;
            return no(code, res.status === 404 || res.status === 410 ? `${code} (page gone or moved)` : code);
          }
          // The site's header goes into the report, so only plain header characters are kept.
          const type = (res.headers.get("content-type") || "").replace(/[^A-Za-z0-9_/.+;= "-]/g, "").slice(0, 80);
          const mime = type.split(";")[0].trim().toLowerCase();
          if (mime && !/html|xml|^text\//.test(mime)) { await drop(res); return no("not a web page", `not a web page (${mime})`); }
          const { over, bytes } = await readCapped(res, maxBytes);
          if (over) return no("too large", `larger than the size cap of ${maxBytes} bytes`);
          const text = decodeBody(bytes, type);
          // A PDF sent with no type, or as text, must not come out as "the words are not there".
          if (text.startsWith("%PDF-")) return no("not a web page", "not a web page (a PDF)");
          const texts = mime.startsWith("text/") && mime !== "text/html" && mime !== "text/xml" ? plainTexts(text) : htmlTexts(text);
          return { ok: true, ...texts, ...(url.href !== start ? { finalUrl: url.href } : {}) };
        });
        if (!out.next) return out;
        url = out.next;
        url.hash = "";
      }
      return no("too many redirects");
    } catch (e) {
      const { code, reason } = failure(e);
      return no(code, reason, { noAnswer: true });
    }
  };
}
