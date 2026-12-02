#!/usr/bin/env node

/**
 * oh-my-beads session start hook (CC shell).
 *
 * The behavior lives in scripts/core/session-start.mjs: this shell reads the
 * hook payload from stdin, hands it to the core with a CC host, and prints the
 * hook output object the core returns. A payload that does not parse is `{}`,
 * the old "no input or invalid JSON — use defaults" path.
 *
 * Usage:
 *   SessionStart: node run.cjs session-start.mjs
 *
 * The CC host supplies the two values the core may not read by itself: the
 * Node version (prerequisite warning) and CLAUDE_PLUGIN_DATA (statusline copy).
 */

import { ccHost } from "./core/host.mjs";
import { printOutput } from "./helpers.mjs";
import { handle } from "./core/session-start.mjs";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", async () => {
  const host = ccHost({ runtime: { nodeVersion: process.versions.node } });
  let data = {};
  try { data = JSON.parse(input.trim()); } catch { /* no input or invalid JSON: defaults */ }
  // P2-4: the old wrapper read `data.cwd` here, so a JSON `null` payload was an
  // uncaught TypeError: node printed the stack on stderr, exited 1 and wrote no
  // stdout. Read the same property again (a no-op for a real object) so the CC
  // boundary keeps those bytes instead of exiting silently.
  void data.cwd;
  printOutput(await handle(data, host), host);
});
