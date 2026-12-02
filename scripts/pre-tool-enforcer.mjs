#!/usr/bin/env node

/**
 * oh-my-beads pre-tool enforcer: PreToolUse hook, CC shell.
 *
 * The behavior lives in scripts/core/pre-tool-enforcer.mjs (pi port P1.7). This shell
 * reads the hook payload from stdin, hands it to the core with a CC host and prints
 * the decision object the core returns (one JSON.stringify, no trailing newline).
 * Unparseable stdin is passed as `undefined`, which the core answers with `allow`,
 * as before. Any other error is not caught here: it surfaces as an uncaught
 * exception (exit 1), which the hook entry's `onFailure: "block"` turns into a block
 * for Bash, exactly as the single-file hook did.
 *
 * Usage:
 *   PreToolUse: node run.cjs pre-tool-enforcer.mjs
 */

import { ccHost } from "./core/host.mjs";
import { printOutput } from "./helpers.mjs";
import { handle } from "./core/pre-tool-enforcer.mjs";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  const host = ccHost();
  let data;
  try { data = JSON.parse(input.trim()); } catch { data = undefined; }
  printOutput(handle(data, host), host);
});
