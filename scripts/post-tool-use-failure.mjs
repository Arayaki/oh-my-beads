#!/usr/bin/env node

/**
 * oh-my-beads PostToolUseFailure — CC shell.
 *
 * The behavior lives in scripts/core/post-tool-use-failure.mjs: this shell reads
 * the hook payload from stdin, hands it to the core with a CC host, and prints
 * the hook output object the core returns. Parse failures are passed through as
 * `null` so the core keeps the old parse-failure output.
 */

import { ccHost } from "./core/host.mjs";
import { printOutput } from "./helpers.mjs";
import { handle } from "./core/post-tool-use-failure.mjs";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", async () => {
  const host = ccHost();
  let data = null;
  let parsed = false;
  try { data = JSON.parse(input.trim()); parsed = true; } catch { /* unparseable: core emits the empty notice */ }
  // CC parity: the old wrapper read `data.cwd` after a good parse, so a JSON `null` was an
  // uncaught TypeError (stack on stderr, exit 1, no stdout). Keep those bytes; pi is unaffected.
  if (parsed) void data.cwd;
  printOutput(await handle(data, host), host);
});
