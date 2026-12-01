#!/usr/bin/env node

/**
 * oh-my-beads keyword detector — UserPromptSubmit hook (CC shell).
 *
 * The behavior lives in scripts/core/keyword-detector.mjs: this shell reads the
 * hook payload from stdin, hands it to the core with a CC host, and prints the
 * hook output object the core returns. Unparseable stdin is passed through as
 * the raw text, which is the old plain-text prompt path.
 *
 * Usage:
 *   UserPromptSubmit: node run.cjs keyword-detector.mjs
 */

import { ccHost } from "./core/host.mjs";
import { printOutput } from "./helpers.mjs";
import { handle } from "./core/keyword-detector.mjs";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", async () => {
  const host = ccHost();
  const text = input.trim();
  let payload = text;
  try { payload = JSON.parse(text); } catch { /* plain text prompt */ }
  printOutput(await handle(payload, host), host);
});
