#!/usr/bin/env node

/**
 * oh-my-beads SessionEnd hook.
 *
 * Runs when the Claude Code session ends. Responsibilities:
 * 1. Write final session summary to state
 * 2. Mark stale active sessions as "session_ended"
 * 3. Clean up dangling state (but NOT source files)
 *
 * SessionEnd has a 1.5s default budget (plugin timeouts cannot raise it) and Claude Code
 * discards its JSON output, so this hook writes state first and prints nothing.
 *
 * Safety:
 * - Never modifies source code
 * - Atomic writes to prevent corruption
 * - Graceful: failures never block Claude Code shutdown
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from "fs";
import { join, dirname } from "path";
import { resolveStateDir } from "./state-tools/resolve-state-dir.mjs";
import { readJson, writeJsonAtomic } from "./helpers.mjs";
import { killRuns } from "./supervisor-launch.mjs";

// --- Main ---
// SessionEnd is not wrapped by run.cjs, so the Supervisor-child guard lives here (W13).
if (process.env.OMB_SUPERVISOR_RUN === "1") process.exit(0);

let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  let data;
  try {
    data = JSON.parse(input.trim());
  } catch {
    return;
  }

  const directory = data.cwd || process.cwd();
  const { stateDir } = resolveStateDir(directory, data);
  const sessionFile = join(stateDir, "session.json");

  // Kill a still-running Supervisor child and mark its run FAILED (spec 2.2 "Cancel").
  try {
    if (existsSync(join(stateDir, "supervisor.json"))) killRuns(directory, stateDir, "session-end");
  } catch { /* best effort */ }

  // Read session state
  const session = readJson(sessionFile);

  // No session or already inactive — nothing to clean up
  if (!session || !session.active) {
    return;
  }

  const now = new Date().toISOString();

  // Mark session as ended (preserve phase for resume detection)
  session.session_ended_at = now;
  session.last_checked_at = now;

  // Only deactivate if in a non-critical phase
  // Critical phases (execution, review) should remain resumable
  const criticalPhases = new Set([
    "phase_5_execution", "phase_6_review", "phase_6_5_full_review", "fast_execution", "fast_turbo",
  ]);

  if (!criticalPhases.has(session.current_phase)) {
    session.active = false;
    session.deactivated_reason = "session_ended";
  }

  // Write updated state
  writeJsonAtomic(sessionFile, session);

  // Clean up transient state files (no value across sessions)
  const errorFile = join(stateDir, "last-tool-error.json");
  if (existsSync(errorFile)) {
    try {
      writeJsonAtomic(errorFile, { cleared_at: now, reason: "session_end" });
    } catch { /* best effort */ }
  }

  // Clear injected-skills.json so skills can be re-injected in the next session
  const injectedSkillsFile = join(stateDir, "injected-skills.json");
  if (existsSync(injectedSkillsFile)) {
    try {
      writeJsonAtomic(injectedSkillsFile, { cleared_at: now, reason: "session_end" });
    } catch { /* best effort */ }
  }

});
