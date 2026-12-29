// robots.txt rules. No network, no disk.

// The same address can be written in several ways; rules and paths are compared in one of them.
const canonical = (s) => s
  .replace(/[^\x00-\x7f]+/g, (c) => encodeURIComponent(c))
  .replace(/%([0-9a-f]{2})/gi, (m, h) => {
    const c = String.fromCharCode(parseInt(h, 16));
    return /[A-Za-z0-9._~-]/.test(c) ? c : m.toUpperCase();
  });

/** Does a rule's pattern ("*" is anything, a final "$" is the end) cover this path? No regex, so no runaway matching. */
function covers(pattern, path) {
  const anchored = pattern.endsWith("$");
  const parts = (anchored ? pattern.slice(0, -1) : pattern).split("*");
  if (!path.startsWith(parts[0])) return false;
  let pos = parts[0].length;
  if (parts.length === 1) return !anchored || path.length === pos;
  for (const part of parts.slice(1, -1)) {
    const i = path.indexOf(part, pos);
    if (i < 0) return false;
    pos = i + part.length;
  }
  const last = parts[parts.length - 1];
  if (anchored) return path.length - last.length >= pos && path.endsWith(last);
  return path.indexOf(last, pos) >= 0;
}

/**
 * Parses robots.txt for one product token: its own group if there is one, else "*".
 * @returns {{allows:(pathAndQuery:string)=>boolean, crawlDelay:number}} crawlDelay in seconds, 0 when none is asked for.
 */
export function parseRobots(txt, token) {
  const groups = []; // { agents, rules, delay }
  let group = null;
  let lastWasAgent = false;
  for (const raw of String(txt).replace(/^\ufeff/, "").split(/\r\n|\r|\n/)) {
    const m = raw.replace(/#.*$/, "").trim().match(/^([A-Za-z-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    const value = m[2].trim();
    if (key === "user-agent") {
      if (!group || !lastWasAgent) groups.push((group = { agents: [], rules: [], delay: 0 }));
      group.agents.push(value.toLowerCase().split("/")[0]);
      lastWasAgent = true;
      continue;
    }
    if (key !== "allow" && key !== "disallow" && key !== "crawl-delay") continue;
    lastWasAgent = false;
    if (!group || !value) continue;
    if (key === "crawl-delay") group.delay = Number(value) > 0 ? Number(value) : 0;
    else group.rules.push({ allow: key === "allow", pattern: canonical(value) });
  }
  let mine = groups.filter((g) => g.agents.includes(token.toLowerCase()));
  if (mine.length === 0) mine = groups.filter((g) => g.agents.includes("*"));
  const rules = mine.flatMap((g) => g.rules);
  return {
    crawlDelay: Math.max(0, ...mine.map((g) => g.delay)),
    allows(pathAndQuery) {
      const path = canonical(pathAndQuery);
      let best = null; // the longest rule wins; on a tie, "allow"
      for (const r of rules) {
        if (!covers(r.pattern, path)) continue;
        if (!best || r.pattern.length > best.pattern.length || (r.pattern.length === best.pattern.length && r.allow)) best = r;
      }
      return best ? best.allow : true;
    },
  };
}
