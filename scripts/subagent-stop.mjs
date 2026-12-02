#!/usr/bin/env node

/**
 * oh-my-beads consolidated SubagentStop handler — CC shell.
 *
 * The behavior lives in scripts/core/subagent-stop.mjs: this shell reads the hook
 * payload from stdin, hands it to the core with a CC host, and prints the hook
 * output object the core returns. `null` means "print nothing": on success an
 * additionalContext would ALSO keep the subagent running.
 *
 * Input (documented SubagentStop fields): stop_hook_active, agent_id, agent_type,
 * agent_transcript_path, last_assistant_message, plus common fields (cwd, session_id).
 * Output (stdout JSON): only on missing deliverables.
 *
 * The CC branch of the core keeps the old ordering: the tracking entry is marked
 * stopped before the handback is validated (CONTRACTS C6).
 *
 * Usage:
 *   SubagentStop: node run.cjs subagent-stop.mjs
 */

import { ccHost } from "./core/host.mjs";
import { printOutput } from "./helpers.mjs";
import { handle } from "./core/subagent-stop.mjs";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", async () => {
  const host = ccHost();
  let data = null;
  let parsed = false;
  try { data = JSON.parse(input.trim()); parsed = true; } catch { /* unparseable: nothing to verify, print nothing */ }
  // CC parity: a parsed JSON `null` crashed the old wrapper here (exit 1, no stdout).
  if (parsed) void data.cwd;
  const output = await handle(data, host);
  if (output) printOutput(output, host);
});
