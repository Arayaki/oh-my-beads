#!/usr/bin/env node

/**
 * oh-my-beads subagent tracker — CC shell (SubagentStart).
 *
 * The behavior lives in scripts/core/subagent-tracker.mjs: this shell reads the
 * hook payload from stdin, hands it to the core with a CC host, and prints the
 * hook output object the core returns. Parse failures are passed through as
 * `null` so the core keeps the old parse-failure output.
 *
 * Usage:
 *   SubagentStart: node run.cjs subagent-tracker.mjs
 *
 * SubagentStop is handled by subagent-stop.mjs (see hooks.json).
 */

import { ccHost } from "./core/host.mjs";
import { printOutput } from "./helpers.mjs";
import { handle } from "./core/subagent-tracker.mjs";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", async () => {
  const host = ccHost();
  let data = null;
  try { data = JSON.parse(input.trim()); } catch { /* unparseable: core emits the empty notice */ }
  printOutput(await handle(data, host), host);
});
