#!/usr/bin/env node

/**
 * oh-my-beads pre-compact — CC shell (PreCompact).
 *
 * The behavior lives in scripts/core/pre-compact.mjs: this shell reads the hook
 * payload from stdin, hands it to the core with a CC host, and writes the text
 * the core returns. Claude Code discards `systemMessage`/`continue` for
 * PreCompact and uses plain stdout as extra instructions for the compaction
 * summary (REF hooks.md "PreCompact").
 */

import { ccHost } from "./core/host.mjs";
import { handle } from "./core/pre-compact.mjs";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", async () => {
  const host = ccHost();
  let data = null;
  let parsed = false;
  try { data = JSON.parse(input.trim()); parsed = true; } catch { /* unparseable: the core writes nothing */ }
  // CC parity: the old wrapper read `data.cwd` after a good parse, so a JSON `null` was an
  // uncaught TypeError (stack on stderr, exit 1, no stdout). Keep those bytes; pi is unaffected.
  if (parsed) void data.cwd;
  const instructions = await handle(data, host);
  if (instructions) process.stdout.write(instructions);
});
