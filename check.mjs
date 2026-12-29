#!/usr/bin/env node
// Checks that the words you quoted are still on the pages you quoted them from. See README.md.

import { run } from "./lib/run.mjs";

// Failed until proven otherwise: a run that stops without finishing must not end with "all fine".
process.exitCode = 3;
run(process.argv.slice(2)).then((code) => { process.exitCode = code; }, (e) => {
  console.error(`quote-checker crashed: ${e instanceof Error ? e.stack || e.message : e}`);
  process.exitCode = 3;
});
