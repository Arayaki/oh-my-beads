#!/usr/bin/env node
"use strict";

/**
 * oh-my-beads persistent mode — CC shell for the Stop hook.
 *
 * The behavior lives in scripts/core/persistent-mode.mjs. This file stays CJS
 * because hooks.json runs it directly (`node scripts/persistent-mode.cjs`); it
 * reaches the ESM core with a dynamic import (plan §4). It reads stdin, prints
 * the Stop output object the core returns, and keeps the old failure path: any
 * error lets the stop through with the same bytes as before.
 */

// Headless Supervisor child: this hook is not wrapped by run.cjs, so guard here (W13).
if (process.env.OMB_SUPERVISOR_RUN === "1") process.exit(0);

const { printOutput } = require("./helpers.cjs");

async function main() {
  let input = "";
  for await (const chunk of process.stdin) input += chunk;

  // Unparseable stdin keeps the old `{}` payload, so the state lookup still runs.
  let data = {};
  try { data = JSON.parse(input); } catch { /* the old code kept {} */ }

  const { ccHost } = await import("./core/host.mjs");
  const { handle } = await import("./core/persistent-mode.mjs");

  const output = await handle(data, ccHost());
  if (output) printOutput(output);
}

main().catch(() => printOutput({ continue: true, suppressOutput: true }));
