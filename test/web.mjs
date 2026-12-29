// A stand-in for fetch and for the clock. Nothing in the tests leaves the machine.

globalThis.fetch = async () => { throw new Error("a test tried to use the network"); };

/** `routes` maps an address to a body, {status, body, type, location} or an Error. robots.txt is 404 unless given. */
export function fakeWeb(routes) {
  const web = { calls: [], waits: [], time: 0 };
  web.clock = () => web.time;
  web.sleep = async (ms) => { web.waits.push(ms); web.time += ms; };
  web.fetchImpl = async (url, init) => {
    web.calls.push({ url, init, at: web.time });
    let r = routes[url];
    if (r === undefined && url.endsWith("/robots.txt")) r = { status: 404 };
    if (r === undefined) throw new Error(`no route for ${url}`);
    if (r instanceof Error) throw r;
    if (typeof r === "string") r = { body: r };
    const headers = { "content-type": r.type ?? "text/html; charset=utf-8", ...(r.location ? { location: r.location } : {}) };
    return new Response(r.body ?? null, { status: r.status ?? 200, headers });
  };
  web.pages = () => web.calls.map((c) => c.url).filter((u) => !u.endsWith("/robots.txt"));
  return web;
}

export const FILLER = "These are the terms of the service, set out in full for every customer. ".repeat(30);
export const html = (body) => `<html><head><title>Terms</title></head><body><p>${FILLER}</p>${body}</body></html>`;
