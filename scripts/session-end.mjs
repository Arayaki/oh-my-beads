#!/usr/bin/env node

/**
 * oh-my-beads SessionEnd — CC shell.
 *
 * The behavior lives in scripts/core/session-end.mjs. SessionEnd has a 1.5 s
 * budget (plugin timeouts cannot raise it) and Claude Code discards its JSON
 * output, so this shell prints nothing: it only hands stdin to the core.
 *
 * The Supervisor-child guard stays here as well as in the core: SessionEnd is
 * invoked directly (not through run.cjs), and a headless Supervisor run must
 * exit before it reads its stdin at all (W13).
 */

import { ccHost } from "./core/host.mjs";
import { handle } from "./core/session-end.mjs";

if (process.env.OMB_SUPERVISOR_RUN === "1") process.exit(0);

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", async () => {
  const host = ccHost();
  let data = null;
  let parsed = false;
  try { data = JSON.parse(input.trim()); parsed = true; } catch { /* unparseable: the core does nothing */ }
  // CC parity: the old wrapper read `data.cwd` after a good parse, so a JSON `null` was an
  // uncaught TypeError (stack on stderr, exit 1, no stdout). Keep those bytes; pi is unaffected.
  if (parsed) void data.cwd;
  await handle(data, host);
});
