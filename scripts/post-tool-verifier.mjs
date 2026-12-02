#!/usr/bin/env node

/**
 * oh-my-beads post-tool verifier — PostToolUse hook, CC shell.
 *
 * The behavior lives in scripts/core/post-tool-verifier.mjs (pi port P1.6): this
 * shell reads the hook payload from stdin, hands it to the core with a CC host, and
 * prints the hook output object the core returns. `null` input (unparseable stdin)
 * is the old parse-failure path: the core answers with the empty PostToolUse note,
 * exactly as before.
 *
 * Input (documented PostToolUse fields): hook_event_name, tool_name, tool_input,
 * tool_response, plus common fields (cwd, session_id, agent_id, agent_type,
 * transcript_path).
 * Output (stdout JSON): the hook output object; `additionalContext` carries the
 * failure / clipping / SLP-warning text.
 *
 * Usage:
 *   PostToolUse: node run.cjs post-tool-verifier.mjs
 */

import { ccHost } from "./core/host.mjs";
import { printOutput } from "./helpers.mjs";
import { handle } from "./core/post-tool-verifier.mjs";

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", async () => {
  const host = ccHost();
  let data = null;
  let parsed = false;
  try { data = JSON.parse(input.trim()); parsed = true; } catch { /* unparseable: nothing to verify */ }
  // CC parity: the old wrapper read `data.cwd` after a good parse, so a JSON `null` was an
  // uncaught TypeError (stack on stderr, exit 1, no stdout). Keep those bytes; pi is unaffected.
  if (parsed) void data.cwd;
  const output = await handle(data, host);
  if (output) printOutput(output, host);
});
