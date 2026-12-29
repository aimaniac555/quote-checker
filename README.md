# quote-checker

If you quote web pages, the words can change after you have published. This small program reads each page on your list and tells you whether your quote is still there. It is for writers, researchers and developers. It runs with Node 22 or later, has no dependencies, and only reads: it never edits your list or your text.

Made by SurveyToAI. MIT licence, see `LICENSE`.

## Quick start

1. Write your list, for example `quotes.json` (or start from `quotes.example.json`):

```json
[
  {
    "id": "iana-example-domains",
    "quote": "a number of domains such as example.com and example.org are maintained for documentation purposes",
    "url": "https://www.iana.org/help/example-domains",
    "readOn": "2026-01-15"
  }
]
```

`id`, `quote` and `url` are required, and each `id` must be different. `readOn` (the day you read the page, YYYY-MM-DD) is optional and is shown in the report.

2. Run it, giving the address of **your own** contact page:

```sh
node check.mjs quotes.json --contact https://your-site.example/contact
```

Put your real address in place of `https://your-site.example/contact`: the program refuses example and local addresses. You can set `QUOTE_CHECKER_CONTACT` instead of typing `--contact` each time, and then `node check.mjs quotes.json` is enough.

## What the answers mean

- **Found**: the words are in the readable text of the page. This does not mean that the text around them is unchanged: a sentence can be kept while the one before it now says the opposite.
- **Not found**: the page was read and the words are not in it. Also when they are only struck through or hidden by the page itself.
- **Found in part**: your quote is cut with `...` or `[...]`, and some of the pieces are there and others are not, or they are all there in another order.
- **Could not read**: no judgement. The report gives the reason: an HTTP error, `robots.txt`, a time limit, a bot check or error page, a page with almost no readable text (often one that needs JavaScript), words that are only in the page's code, a file that is not a web page (PDF, for instance), or a page larger than the size cap.

"Could not read" never means the words are gone. Open the page yourself.

## How quotes are compared

The page's text and your quote are evened out in the same way: spaces and line breaks, curly and straight quote marks, kinds of dash, the ellipsis character. **Capitals, words and punctuation must be the same**, and the match must be whole words ("available" is not found inside "unavailable").

A quote with `...` is also looked for piece by piece. It is **found** when every piece is there in the order you wrote them. What you left out is not compared, however long it is, so read such a quote on the page from time to time. A very short piece proves little.

## Only news

The first run lists everything. After that, the report lists a quote only when it is new in your list (or you edited its words or address), or its answer or the reason for it has changed. Quotes that are still wrong are counted in one line. `--all` lists every quote.

Each run prints the report and saves it in `reports/` beside your list. What was seen is kept in `quotes.state.json` (named after your list). Delete that file to start again. If no server answers at all, for example because you are offline, the state is left as it was.

Do not run two checks on the same list at the same time: both write the same state file.

## Behaving well on other people's sites

- **It says who it is.** The user agent is `quote-checker/1.0 (+your contact address)`. It does not imitate a browser and has no option to do so. Some sites refuse programs; those pages come out as "could not read".
- **robots.txt** is read for every site, and for every redirect, before a page is asked for. Rules for `quote-checker` are used if there are any, otherwise the rules for `*`. A `Crawl-delay` is obeyed; above 60 seconds the site is not asked. If `robots.txt` answers with a server error or "too many requests", or does not answer, nothing on that site is asked for. Other errors, such as 404, count as no rules (RFC 9309).
- **It goes slowly.** One request at a time, at least 2 seconds between requests to one host (`--delay`, never under 1 second). A host that answers "too many requests" is not asked again in that run.
- **Limits.** 20 seconds for each request (`--timeout`), 5 MB for each page, 5 redirects. Each page is read once a run, however many quotes it has.

A site's terms may say more than its `robots.txt`; it is for you to follow them. The program fetches whatever addresses your list holds and follows their redirects, so only run lists you have looked at.

## Options

```
--contact <url>   required (or set QUOTE_CHECKER_CONTACT)
--state <file>    default: <quotes>.state.json beside the list
--reports <dir>   default: reports/ beside the list
--all             list every quote, not only the news
--delay <ms>      wait between requests to one host (default 2000, at least 1000)
--timeout <ms>    time limit for one request (default 20000)
--min-text <n>    a page with fewer readable characters is "could not read" (default 1500)
```

A page under `--min-text` characters is only "could not read" when the quote is **not** there. Lower it if you quote pages that really are short.

Exit codes, for scripts: `0` nothing new needs a look; `1` a new or changed quote is not found, found in part or could not be read; `2` bad arguments, list or contact address; `3` the run failed, or no server answered.

## What it cannot do

- It does not run JavaScript.
- It does not read PDF files.
- It reads what the server sends to your machine. Sites may show other words in another country, or to a signed-in reader.
- Text hidden by a style sheet, not by the page's own markup, may be counted as readable.
- The whole-word rule assumes spaces between words, so it is not suited to languages written without them.

## Tests

```sh
npm test
```

The tests use made-up pages and a stand-in for `fetch`. They do not touch the network.
