/**
 * oh-my-beads core — SessionEnd (pi port P1.2).
 *
 * Ends the workflow cleanly for the *root* process: note the session end time,
 * deactivate outside a critical phase (so resume detection can restore a live
 * phase), kill a still-running Supervisor child and clear per-session transient
 * state. SessionEnd discards hook JSON on CC and has a 1.5 s budget, so this core
 * returns null and writes nothing to stdout; the CC shell prints nothing either.
 *
 * Core contract (plan §4, CONTRACTS.md C1):
 *  - no stdin, no stdout, no process exit: `handle(input, host)` returns null and
 *    the CC shell (scripts/session-end.mjs) prints nothing. The pi adapter decides
 *    which pi event it wires here.
 *  - `input` is the parsed SessionEnd payload, or `null` when the shell could not
 *    parse its stdin: then nothing happens at all (the old parse-failure path).
 *  - every process-shaped value comes from `host` (host.env for OMB_SUPERVISOR_RUN
 *    and OMB_HOME, host.now for timestamps, host.projectDir for the cwd fallback).
 *
 * C1 lifecycle — only the root may end a workflow. A peer (a sub-agent's own
 * session, a revived child, an async run) ending must not deactivate the
 * workflow, kill its Supervisor or clear its transient state; that is what
 * `isWorkflowRoot()` decides:
 *  - an explicit identity (`input.workflow`, supplied by the pi adapter that owns
 *    workflow identity) with `isRoot: true`
 *    or with no peer marker and a lead role is the root;
 *  - an explicit identity carrying `peerId`, `runId`, `parentId` or `index > 0`,
 *    or a non-lead role, is a peer: this core does nothing;
 *  - no identity at all is the root on a CC host (SessionEnd never fires in a CC
 *    sub-agent, and the old behavior is preserved byte for byte) and is *not
 *    proven* the root on a pi host, so a pi shell that supplies no identity never
 *    deactivates the workflow instead of silently ending it on a peer's exit.
 */

import { existsSync } from "fs";
import { join } from "path";
import { resolveStateDir } from "../state-tools/resolve-state-dir.mjs";
import { readJson, writeJsonAtomic, stripAgentPrefix } from "../helpers.mjs";
import { killRuns } from "../supervisor-launch.mjs";

// A session that ends inside one of these phases stays `active` so it is resumable.
const CRITICAL_PHASES = new Set([
  "phase_5_execution", "phase_6_review", "phase_6_5_full_review", "fast_execution", "fast_turbo",
]);

// Roles that own the workflow (C1). Anything else with an identity is a peer.
const ROOT_ROLES = new Set(["master", "lead", "root"]);

/** The optional C1 identity object, or null when the shell supplies none. */
function identityOf(input) {
  const identity = input?.workflow;
  return identity && typeof identity === "object" ? identity : null;
}

/**
 * May this caller end the workflow? See the header note for the three cases.
 * @param {object} input
 * @param {object} host
 * @returns {boolean}
 */
export function isWorkflowRoot(input, host) {
  const identity = identityOf(input);
  if (!identity) return host?.kind !== "pi";
  if (identity.isRoot === true) return true;
  for (const marker of ["peerId", "parentId", "runId"]) {
    if (identity[marker] !== undefined && identity[marker] !== null) return false;
  }
  if (typeof identity.index === "number" && identity.index > 0) return false;
  const role = stripAgentPrefix(identity.role);
  if (role && !ROOT_ROLES.has(role)) return false;
  return true;
}

// --- Main ---

/**
 * @param {object|null} input — parsed SessionEnd payload, null when unparseable
 * @param {object} host — scripts/core/host.mjs host (ccHost() or piHost())
 * @returns {null} SessionEnd output is discarded; the shell prints nothing
 */
export async function handle(input, host) {
  // A headless Supervisor child never cleans up the workflow it observes (W13).
  if (host?.env?.OMB_SUPERVISOR_RUN === "1") return null;

  // Unparseable stdin: nothing happens, exactly as before.
  if (!input || typeof input !== "object") return null;

  // C1: only the root ends the workflow. A peer's exit leaves session.json, the
  // Supervisor run and the transient state of the workflow untouched.
  if (!isWorkflowRoot(input, host)) return null;

  const directory = input.cwd || host.projectDir;
  const { stateDir } = resolveStateDir(directory, input, host);
  const sessionFile = join(stateDir, "session.json");

  // Kill a still-running Supervisor child and mark its run FAILED (spec 2.2 "Cancel").
  try {
    if (existsSync(join(stateDir, "supervisor.json"))) killRuns(directory, stateDir, "session-end", host);
  } catch { /* best effort */ }

  // No session or already inactive — nothing to clean up
  const session = readJson(sessionFile);
  if (!session || !session.active) return null;

  const now = new Date(host.now()).toISOString();

  // Mark session as ended (preserve phase for resume detection)
  session.session_ended_at = now;
  session.last_checked_at = now;

  // Only deactivate if in a non-critical phase
  // Critical phases (execution, review) should remain resumable
  if (!CRITICAL_PHASES.has(session.current_phase)) {
    session.active = false;
    session.deactivated_reason = "session_ended";
  }

  // Write updated state
  writeJsonAtomic(sessionFile, session, host);

  // Clean up transient state files (no value across sessions)
  const errorFile = join(stateDir, "last-tool-error.json");
  if (existsSync(errorFile)) {
    writeJsonAtomic(errorFile, { cleared_at: now, reason: "session_end" }, host);
  }

  // Clear injected-skills.json so skills can be re-injected in the next session
  const injectedSkillsFile = join(stateDir, "injected-skills.json");
  if (existsSync(injectedSkillsFile)) {
    writeJsonAtomic(injectedSkillsFile, { cleared_at: now, reason: "session_end" }, host);
  }

  return null;
}
