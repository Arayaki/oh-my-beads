/**
 * oh-my-beads core — persistent mode (the Stop hook), pi port P1.4.
 *
 * The autonomy engine. A Stop request while a workflow is live and mid-phase is
 * blocked with the next instruction; every case that should end the turn (no
 * session, stale state, terminal phase, cancel, awaiting confirmation, a running
 * OMB subagent, context pressure, no progress, the reinforcement cap) is allowed.
 *
 * Core contract (plan §4, CONTRACTS.md):
 *  - `handle(input, host)` returns the CC Stop output object and nothing else: no
 *    stdin, no stdout, no exit, no console output. The CC shell
 *    (scripts/persistent-mode.cjs) prints it, so stdout stays byte-identical.
 *  - policy and delivery are separate. `stopDecision()` is the decision alone — an
 *    `allow` with a code, or a `block` with the continuation text — and it writes
 *    nothing; `handle()` applies the state writes the decision asks for and
 *    serializes it as the CC Stop output. A pi host translates the decision
 *    itself: the root adaptation and the logical-request limit belong to C6. This
 *    core never asks a peer to continue, spawns nothing and writes no message.
 *  - every process-shaped value comes from `host`: `host.env` for OMB_HOME,
 *    `host.projectDir` for the cwd fallback, `host.now` for every timestamp and
 *    `host.pid` for the atomic tmp name.
 *  - a headless Supervisor child (OMB_SUPERVISOR_RUN=1) gets no output at all (W13).
 *
 * The CJS shell stays CJS because hooks.json runs it directly; it reaches this
 * module with a dynamic import (plan §4).
 *
 * Claude Code Stop hook input schema (REF hooks.md "Stop input"):
 *   - hook_event_name: 'Stop'
 *   - stop_hook_active: boolean (true when already continuing because of a stop hook)
 *   - last_assistant_message: string
 *   - background_tasks: [{id, type, status, description, agent_type?, ...}]
 *   - session_crons: [...]
 *   - session_id, transcript_path, cwd (base fields)
 *
 * Claude Code itself caps consecutive stop-hook continuations at 8 (reset by any tool
 * call; raise with CLAUDE_CODE_STOP_HOOK_BLOCK_CAP). We additionally allow the stop when
 * stop_hook_active is true and no tool call ran since our last block (no progress).
 *
 * Context limits and user aborts are handled by the engine BEFORE the Stop hook fires.
 * Context pressure below is a best-effort heuristic on the transcript tail (the fields
 * it reads are not documented hook input); when it trips we checkpoint and allow the stop.
 *
 * Safety:
 * - Max 50 reinforcements before allowing stop (circuit breaker)
 * - 2-hour staleness timeout (prevents blocking new sessions)
 * - Respects cancel signals from keyword-detector
 * - Pre-compact checkpoint writing for session recovery
 */

import { existsSync, mkdirSync, writeFileSync, openSync, fstatSync, readSync, closeSync } from "fs";
import { join } from "path";

import { readJson, writeJsonAtomic, buildStopBlockOutput, isRegularFile } from "../helpers.mjs";
import { resolveStateDir, resolveHandoffsDir } from "../state-tools/resolve-state-dir.mjs";
import { workflowSelection } from "./workflow.mjs";
import { processMemoryAndFeedbackTags } from "./post-tool-verifier.mjs";

// --- Constants ---
const MAX_REINFORCEMENTS = 50;
const STALE_THRESHOLD_MS = 2 * 60 * 60 * 1000; // 2 hours
const CONTEXT_PRESSURE_THRESHOLD = 0.85; // best-effort heuristic, see header
const TRANSCRIPT_TAIL_BYTES = 8192;

const TERMINAL_PHASES = new Set([
  "complete", "completed", "failed", "cancelled", "canceled",
  "fast_complete",
]);

const PHASE_CONTINUATIONS = {
  // Mr.Beads phases (7-step workflow)
  "bootstrap":                "Continue to Phase 1: Spawn Scout for requirements exploration.",
  "phase_1_exploration":      "Continue Phase 1: Scout is clarifying requirements. Wait for CONTEXT.md.",
  "gate_1_pending":           "HITL Gate 1: Present locked decisions to user for approval.",
  "phase_2_planning":         "Continue Phase 2: Architect is drafting the implementation plan. Persist plan after Gate 2 approval.",
  "gate_2_pending":           "HITL Gate 2: Present plan to user for approval or feedback.",
  "phase_3_decomposition":    "Continue Phase 3: Architect is decomposing plan into beads for current phase.",
  "phase_4_validation":       "Continue Phase 4: Validating skill is verifying bead descriptions.",
  "gate_3_pending":           "HITL Gate 3: Ask user to choose Sequential or Parallel execution.",
  "phase_5_execution":        "Continue Phase 5: Workers are implementing beads. Check ls(status='ready') for next bead.",
  "phase_6_review":           "Continue Phase 6: Reviewer is verifying bead implementation.",
  "phase_6_5_full_review":    "Continue Phase 6.5: Full review with specialist agents. Check for P1 findings.",
  "phase_7_summary":          "Continue Phase 7: Generate final summary, write WRAP-UP.md, update learnings.",
  // Mr.Fast phases (lightweight workflow)
  "fast_bootstrap":           "Continue Mr.Fast: Spawn Fast Scout for rapid analysis.",
  "fast_scout":               "Continue Mr.Fast: Scout is analyzing the issue. Wait for analysis summary.",
  "fast_turbo":               "Continue Mr.Fast Turbo: Executor is implementing the fix directly. Wait for completion.",
  "fast_execution":           "Continue Mr.Fast: Executor is implementing the fix. Wait for completion.",
};

// --- Helpers ---

/** The CC Stop "let the turn end" output. Unchanged bytes. */
export function buildAllowStopOutput() {
  return { continue: true, suppressOutput: true };
}

/** ISO timestamp from the injected clock. */
function nowIso(host) {
  return new Date(host.now()).toISOString();
}

function isStale(state, host) {
  if (!state) return true;
  const lastChecked = state.last_checked_at ? new Date(state.last_checked_at).getTime() : 0;
  const startedAt = state.started_at ? new Date(state.started_at).getTime() : 0;
  const mostRecent = Math.max(lastChecked, startedAt);
  if (mostRecent === 0) return true;
  return (host.now() - mostRecent) > STALE_THRESHOLD_MS;
}

/**
 * True when Stop input lists in-flight OMB subagents (documented `background_tasks`).
 * The session is then "paused waiting for background work", not done.
 * @param {object} data
 * @returns {boolean}
 */
export function hasOmbBackgroundWork(data) {
  const tasks = Array.isArray(data.background_tasks) ? data.background_tasks : [];
  return tasks.some((t) =>
    t && String(t.status || "").toLowerCase() === "running" &&
    t.type === "subagent" && /^oh-my-beads:/i.test(String(t.agent_type || ""))
  );
}

/**
 * Best-effort context pressure from the tail of the transcript.
 * shortcut: regex over undocumented transcript fields; returns null when absent.
 * Replace once Claude Code documents a context-usage hook field.
 * @param {string|null} transcriptPath
 * @returns {number|null} input_tokens / context_window, or null
 */
export function detectContextPressure(transcriptPath) {
  if (!transcriptPath || !isRegularFile(transcriptPath)) return null;
  let fd = null;
  try {
    fd = openSync(transcriptPath, "r");
    const stats = fstatSync(fd);
    const maxBytes = 65_536;
    const readSize = Math.min(stats.size, maxBytes);
    const buffer = Buffer.alloc(readSize);
    readSync(fd, buffer, 0, readSize, stats.size - readSize);
    const tail = buffer.toString("utf8");
    const lines = tail.split("\n");
    // Walk backwards to find the most recent assistant usage entry (including prompt-cached tokens)
    for (let i = lines.length - 1; i >= 0; i--) {
      const line = lines[i].trim();
      if (!line || !line.includes("input_tokens")) continue;
      try {
        const entry = JSON.parse(line);
        const msg = entry?.message && typeof entry.message === "object" ? entry.message : entry;
        const u = msg?.usage;
        if (u && typeof u.input_tokens === "number") {
          const totalIn = (Number(u.input_tokens) || 0)
            + (Number(u.cache_read_input_tokens) || 0)
            + (Number(u.cache_creation_input_tokens) || 0);
          const model = String(msg?.model || entry?.model || "");
          const explicitWin = Number(entry?.context_window) || Number(msg?.context_window) || 0;
          const contextWindow = explicitWin > 0 ? explicitWin : (/\[1m\]|1m\b/i.test(model) ? 1_000_000 : 200_000);
          if (contextWindow > 0 && totalIn > 0) return totalIn / contextWindow;
        }
      } catch { /* partial line at chunk boundary */ }
    }
    // Legacy regex fallback for synthetic fixtures with scalar context_window
    const contextMatch = tail.match(/"context_window"\s*:\s*(\d+)/);
    const inputMatch = tail.match(/"input_tokens"\s*:\s*(\d+)/);
    if (contextMatch && inputMatch) {
      const contextWindow = parseInt(contextMatch[1], 10);
      if (contextWindow > 0) return parseInt(inputMatch[1], 10) / contextWindow;
    }
  } catch { /* best effort */ } finally {
    if (fd !== null) {
      try { closeSync(fd); } catch { /* ignore */ }
    }
  }
  return null;
}

/**
 * The pre-compact checkpoint + handoff a context-pressure stop leaves behind.
 * @param {{stateDir: string, directory: string, state: object, reason: string}} request
 * @param {object} host
 */
function writeCheckpoint(request, host) {
  const { stateDir, handoffsDir, state, reason } = request;
  if (!state) return;
  try {
    const now = nowIso(host);

    // Write checkpoint JSON
    if (!existsSync(stateDir)) mkdirSync(stateDir, { recursive: true });
    const checkpoint = {
      checkpointed_at: now,
      reason,
      phase: state.current_phase || "unknown",
      feature: state.feature_slug || "unknown",
      reinforcement_count: state.reinforcement_count || 0,
      failure_count: state.failure_count || 0,
    };
    writeJsonAtomic(join(stateDir, "checkpoint.json"), checkpoint, host);

    // Write handoff markdown
    const mode = state.mode || "mr.beads";
    if (!existsSync(handoffsDir)) mkdirSync(handoffsDir, { recursive: true });
    const handoff =
      `## Handoff: ${reason} checkpoint\n\n` +
      `**Phase:** ${checkpoint.phase}\n` +
      `**Feature:** ${checkpoint.feature}\n` +
      `**Time:** ${now}\n` +
      `**Reinforcements:** ${checkpoint.reinforcement_count}\n\n` +
      `### Resume\n` +
      `1. Read session state via state-bridge.cjs read (stateDir: ${stateDir})\n` +
      (mode === "mr.beads"
        ? `2. Check beads_village ls(status="ready") for next work\n`
        : `2. Continue the Mr.Fast workflow from the current phase\n`);
    writeFileSync(join(handoffsDir, `checkpoint-${host.now()}.md`), handoff);
  } catch { /* best effort */ }
}

/**
 * Prefer the system-level session; the project-level one is a migration fallback.
 * Both present → the newer `started_at` wins (ties keep the system-level one).
 */
function pickState(sysState, legacyState) {
  if (!sysState) return legacyState ?? null;
  if (!legacyState) return sysState;
  const sysTime = sysState.started_at ? new Date(sysState.started_at).getTime() : 0;
  const legTime = legacyState.started_at ? new Date(legacyState.started_at).getTime() : 0;
  return legTime > sysTime ? legacyState : sysState;
}

/** The continuation text a blocked stop hands back to the model. */
function blockReason(state, phase, count) {
  const continuation = PHASE_CONTINUATIONS[phase] || `Continue working on phase: ${phase}.`;
  const feature = state.feature_slug ? ` Feature: ${state.feature_slug}.` : "";
  const mode = state.mode || "mr.beads";
  const modeLabel = mode === "mr.fast" ? "Mr.Fast" : "Oh-My-Beads (Mr.Beads)";
  const workflowDesc = mode === "mr.fast" ? "The Mr.Fast workflow is active." : "The 7-step workflow is active.";
  const cancelCmd = mode === "mr.fast" ? "cancel mrfast" : "cancel omb";

  return `[${modeLabel.toUpperCase()} — Phase: ${phase} | Reinforcement ${count}/${MAX_REINFORCEMENTS}] ` +
    `${workflowDesc}${feature} ${continuation} ` +
    `Do NOT stop until all phases complete. ` +
    `When finished, run state-bridge.cjs write --active false or say "${cancelCmd}".`;
}

/**
 * Resolve the state this Stop call is about. On pi it is the workflow's state and
 * only a bound root may be asked to continue (CONTRACTS.md C1); an unbound or
 * peer caller selects nothing, and the legacy checkout store is never read
 * (R2-P1-2). CC keeps `resolveStateDir()` exactly as before, legacy read included.
 *
 * @returns {{allowed: boolean, stateDir?: string, legacyDir?: string|null, reason?: string}}
 */
function stopStateDir(data, host) {
  if (host?.kind !== "pi") {
    const directory = data.cwd || host.projectDir;
    const { stateDir, legacyDir } = resolveStateDir(directory, data, host);
    return { allowed: true, stateDir, legacyDir };
  }
  const selection = workflowSelection(data, host);
  if (!selection.ok || !selection.stateDir) return { allowed: false, reason: selection.reason || "no bound workflow" };
  if (!selection.isRoot) return { allowed: false, reason: "not the workflow root" };
  return { allowed: true, stateDir: selection.stateDir, legacyDir: null };
}

/**
 * The Stop policy, without any delivery. Pure: it reads state and returns what
 * should happen to the turn, the state the hook would write and the checkpoint a
 * context-pressure stop leaves behind. `handle()` is what writes them.
 *
 * @param {object|null} input — parsed Stop payload; null/unparseable behaves as {}
 * @param {object} host — scripts/core/host.mjs host (ccHost() or piHost())
 * @returns {{action: "allow"|"block", code: string, phase: string, count: number,
 *   reason: string|null, state: object|null, stateFile: string|null,
 *   nextState: object|null, checkpoint: object|null}}
 */
export function stopDecision(input, host) {
  const data = input && typeof input === "object" ? input : {};
  const resolved = stopStateDir(data, host);
  if (!resolved.allowed) {
    return {
      action: "allow", code: "not_the_workflow_root", phase: "unknown", count: 0,
      reason: null, state: null, stateFile: null, nextState: null, checkpoint: null,
    };
  }
  const { stateDir, legacyDir } = resolved;
  const directory = data.cwd || host.projectDir;
  const stateFile = join(stateDir, "session.json");

  const state = pickState(
    readJson(stateFile),
    legacyDir ? readJson(join(legacyDir, "session.json")) : null,
  );

  /** An `allow` that writes nothing, unless `nextState` says otherwise. */
  const allow = (code, phase, count, nextState = null, checkpoint = null) => ({
    action: "allow", code, phase, count, reason: null,
    state, stateFile, nextState, checkpoint,
  });

  // No active session → allow stop
  if (!state || !state.active) return allow("no_active_session", "unknown", 0);

  const phase = state.current_phase || "unknown";
  const count = state.reinforcement_count || 0;

  // Stale state (>2 hours) → allow stop
  if (isStale(state, host)) return allow("stale", phase, count);

  // Terminal phase → allow stop
  if (TERMINAL_PHASES.has(phase)) return allow("terminal_phase", phase, count);

  // Cancel signal (set by keyword-detector) → allow stop
  if (state.cancel_requested) return allow("cancel_requested", phase, count);

  // Cancel signal file with TTL → allow stop (prevents TOCTOU race)
  // Check both system-level and legacy dirs (legacy is CC-only)
  const cancelSignal = readJson(join(stateDir, "cancel-signal.json"))
    ?? (legacyDir ? readJson(join(legacyDir, "cancel-signal.json")) : null);
  if (cancelSignal && cancelSignal.expires_at) {
    const expiresAt = new Date(cancelSignal.expires_at).getTime();
    if (host.now() < expiresAt) return allow("cancel_signal", phase, count);
  }

  // beads_village MCP server down (set by post-tool-use-failure) → allow stop
  if (state.bv_server_down) return allow("bv_server_down", phase, count);

  // Awaiting confirmation (skill not yet initialized) → allow stop
  if (state.awaiting_confirmation) return allow("awaiting_confirmation", phase, count);

  // OMB subagents still running in the background → session is waiting, not done.
  if (hasOmbBackgroundWork(data)) return allow("background_work", phase, count);

  // Context pressure (merged from context-guard-stop.mjs): checkpoint and let the stop through.
  const contextUsage = detectContextPressure(data.transcript_path);
  if (contextUsage !== null && contextUsage >= CONTEXT_PRESSURE_THRESHOLD) {
    return allow("context_pressure", phase, count,
      { ...state, last_checked_at: nowIso(host), context_limit_stop: true },
      { stateDir, handoffsDir: host.kind === "pi" ? join(stateDir, "handoffs") : resolveHandoffsDir(directory, host), state, reason: "context_pressure" });
  }

  // Loop guard: already continuing because of a stop hook and no tool call ran since
  // our last block → nothing changed, blocking again cannot make progress.
  const toolCount = (readJson(join(stateDir, "tool-tracking.json")) || {}).tool_count || 0;
  if (data.stop_hook_active === true && state.last_block_tool_count === toolCount) {
    return allow("stop_hook_active_no_progress", phase, count, {
      ...state,
      last_checked_at: nowIso(host),
      stop_allowed_reason: "stop_hook_active_no_progress",
    });
  }

  // Circuit breaker: max reinforcements reached → allow stop + deactivate
  const nextCount = count + 1;
  if (nextCount > MAX_REINFORCEMENTS) {
    return allow("max_reinforcements", phase, nextCount, {
      ...state,
      active: false,
      deactivated_reason: "max_reinforcements_reached",
      last_checked_at: nowIso(host),
    });
  }

  // BLOCK THE STOP — session is active, phase is not terminal
  return {
    action: "block",
    code: "active_phase",
    phase,
    count: nextCount,
    reason: blockReason(state, phase, nextCount),
    state,
    stateFile,
    nextState: {
      ...state,
      reinforcement_count: nextCount,
      last_block_tool_count: toolCount,
      last_checked_at: nowIso(host),
    },
    checkpoint: null,
  };
}

/** Apply the state writes a decision asks for. Delivery only; no output here. */
function applyDecision(decision, host) {
  if (decision.checkpoint) writeCheckpoint(decision.checkpoint, host);
  if (decision.nextState) writeJsonAtomic(decision.stateFile, decision.nextState, host);
}

/**
 * The Stop hook: decide, apply the state the decision asks for, return the CC
 * Stop output object. Nothing is printed here — the shell prints it.
 *
 * @param {object|null} input — parsed Stop payload, null when unparseable
 * @param {object} host — scripts/core/host.mjs host (ccHost() or piHost())
 * @returns {object|null} the CC Stop output object, or null for no output at all
 */
export async function handle(input, host) {
  // A headless Supervisor child never answers a Stop (W13).
  if (host?.env?.OMB_SUPERVISOR_RUN === "1") return null;

  // Capture <remember> and <skill-feedback> tags from the assistant's final message (best effort).
  if (input && typeof input.last_assistant_message === "string" && input.last_assistant_message) {
    try {
      const dir = input.cwd || host?.projectDir || "";
      if (dir) processMemoryAndFeedbackTags(input.last_assistant_message, dir, host);
    } catch { /* best effort */ }
  }

  const decision = stopDecision(input, host);
  applyDecision(decision, host);
  return decision.action === "block"
    ? buildStopBlockOutput(decision.reason)
    : buildAllowStopOutput();
}
