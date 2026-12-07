/**
 * oh-my-beads core — PreCompact (pi port P1.2).
 *
 * Before context compaction, persist what the session needs to resume:
 *   1. checkpoint.json (phase, tool tracking, active subagents, worker prompt file)
 *   2. a handoff document under handoffs/
 *   3. a refreshed session.json
 * and return the facts the compaction summary must preserve verbatim.
 *
 * Core contract (plan §4, CONTRACTS.md C1):
 *  - no stdin, no stdout, no process exit: `handle(input, host)` returns the
 *    instructions text (the CC PreCompact contract is plain stdout text, not hook
 *    JSON) and the CC shell (scripts/pre-compact.mjs) writes it when non-empty.
 *    The pi adapter owns its wiring (pi's `session_before_compact`) and can pass
 *    the same text to the summarizer.
 *  - `input` is the parsed hook payload, or `null` when the shell could not parse
 *    its stdin: then nothing is written and "" is returned (the old path).
 *  - every process-shaped value comes from `host` (host.now for the checkpoint
 *    time, host.projectDir for the cwd fallback, host.env through resolveStateDir).
 *
 * Post-compaction re-injection is done by session-start.mjs (source === "compact"),
 * so project memory and priority context are not duplicated here.
 */

import { writeFileSync, existsSync, mkdirSync, readdirSync, statSync } from "fs";
import { join, dirname } from "path";
import { resolveStateDir, resolveHandoffsDir } from "../state-tools/resolve-state-dir.mjs";
import { readJson, writeJsonAtomic } from "../helpers.mjs";
import { workflowSelection, workflowHandoffsDir } from "./workflow.mjs";

// --- Helpers ---
function writeTextFile(path, content) {
  try {
    const dir = dirname(path);
    if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
    writeFileSync(path, content, "utf8");
  } catch { /* best effort */ }
}

// --- Main ---

/**
 * @param {object|null} input — parsed PreCompact payload, null when unparseable
 * @param {object} host — scripts/core/host.mjs host (ccHost() or piHost())
 * @returns {string} the compaction instructions, "" when there is nothing to say
 */
export async function handle(input, host) {
  // Unparseable stdin: nothing written, nothing printed.
  if (!input || typeof input !== "object") return "";

  // P1-1/P2-2: on pi the canonical identity selects the workflow dir and its own
  // handoffs; the CC path keeps the old resolver and the checkout-level handoffs.
  let directory;
  let stateDir;
  let handoffsDir;
  if (host.kind === "pi") {
    const selection = workflowSelection(input, host);
    if (!selection.ok || !selection.stateDir || !selection.isRoot) return "";
    directory = selection.dir;
    stateDir = selection.stateDir;
    handoffsDir = workflowHandoffsDir(selection, host);
  } else {
    directory = input.cwd || host.projectDir;
    stateDir = resolveStateDir(directory, input, host).stateDir;
    handoffsDir = resolveHandoffsDir(directory, host);
  }

  // Read current session state
  const sessionFile = join(stateDir, "session.json");
  const session = readJson(sessionFile);

  if (!session || !session.active) return "";

  const phase = session.current_phase || "unknown";
  const feature = session.feature_slug || "unknown";
  const now = new Date(host.now()).toISOString();

  // Read tool tracking for context
  const tracking = readJson(join(stateDir, "tool-tracking.json")) || {};
  const subagents = readJson(join(stateDir, "subagent-tracking.json")) || { agents: [] };

  // 1. Write checkpoint
  const checkpoint = {
    checkpointed_at: now,
    session: { ...session },
    tool_tracking: {
      files_modified: tracking.files_modified || [],
      tool_count: tracking.tool_count || 0,
      failure_count: (tracking.failures || []).length,
    },
    active_subagents: (subagents.agents || [])
      .filter(a => a.status === "running")
      .map(a => ({ id: a.id, role: a.role, started_at: a.started_at })),
    reason: "pre_compaction",
  };

  // Include worker prompt file path(s) during execution phase for Worker/TestEngineer recovery
  if ((session.mode || "mr.beads") === "mr.beads" && phase === "phase_5_execution") {
    const plansDir = join(directory, ".oh-my-beads", "plans");
    const activeWorkers = (subagents.agents || []).filter(
      (a) => a.status === "running" && (a.role === "worker" || a.role === "test-engineer")
    );
    const matchedFiles = [];
    for (const w of activeWorkers) {
      const candidateIds = [w.bead, w.beadId, w.bead_id, w.id].filter(Boolean);
      for (const candidateId of candidateIds) {
        const rel = `.oh-my-beads/plans/worker-${candidateId}.md`;
        if (existsSync(join(plansDir, `worker-${candidateId}.md`)) && !matchedFiles.includes(rel)) {
          matchedFiles.push(rel);
          break;
        }
      }
    }
    if (matchedFiles.length > 0) {
      checkpoint.worker_prompt_file = matchedFiles[0];
      checkpoint.worker_prompt_files = matchedFiles;
    }
    // Fallback: scan plans directory for the most recently modified worker prompt file
    if (!checkpoint.worker_prompt_file) {
      try {
        if (existsSync(plansDir)) {
          const workerFiles = readdirSync(plansDir)
            .filter(f => f.startsWith("worker-") && f.endsWith(".md"))
            .map(f => {
              let mtimeMs = 0;
              try { mtimeMs = statSync(join(plansDir, f)).mtimeMs; } catch { /* best effort */ }
              return { name: f, mtimeMs };
            })
            .sort((a, b) => (b.mtimeMs - a.mtimeMs) || b.name.localeCompare(a.name));
          if (workerFiles.length > 0) {
            checkpoint.worker_prompt_file = `.oh-my-beads/plans/${workerFiles[0].name}`;
            checkpoint.worker_prompt_files = [checkpoint.worker_prompt_file];
          }
        }
      } catch { /* best effort */ }
    }
  }

  writeJsonAtomic(join(stateDir, "checkpoint.json"), checkpoint, host);

  // 2. Write handoff document
  const activeAgents = checkpoint.active_subagents;
  const filesModified = checkpoint.tool_tracking.files_modified;
  const mode = session.mode || "mr.beads";
  const modeLabel = mode === "mr.fast" ? "Mr.Fast" : "Mr.Beads";

  const handoff = [
    `## Handoff: Pre-Compaction Checkpoint`,
    ``,
    `**Phase:** ${phase}`,
    `**Feature:** ${feature}`,
    `**Checkpointed at:** ${now}`,
    `**Reinforcements:** ${session.reinforcement_count || 0}`,
    `**Failures:** ${session.failure_count || 0}`,
    ``,
    `### Files Modified`,
    filesModified.length > 0
      ? filesModified.map(f => `- ${f}`).join("\n")
      : "- (none yet)",
    ``,
    `### Active Subagents`,
    activeAgents.length > 0
      ? activeAgents.map(a => `- ${a.role} (${a.id}), started ${a.started_at}`).join("\n")
      : "- (none)",
    ``,
    `### Resume Instructions`,
    `1. Read this handoff to understand where work left off`,
    `2. Check session state via state-bridge.cjs read (stateDir: ${stateDir})`,
    mode === "mr.beads"
      ? `3. Check beads_village ls(status="ready") for next work`
      : `3. Continue the Mr.Fast workflow from the current phase`,
    `4. If subagents were active, they may need to be re-spawned`,
    ``,
  ].join("\n");

  writeTextFile(join(handoffsDir, `pre-compact-${host.now()}.md`), handoff);

  // 3. Update session state
  session.last_checked_at = now;
  session.last_compaction = now;
  writeJsonAtomic(sessionFile, session, host);

  // 4. Plain-text instructions for the compaction summary (what it must preserve).
  // Project memory + priority context + checkpoint are re-injected by the SessionStart
  // `compact` branch, so they are not duplicated here.
  return [
    `[oh-my-beads] When summarizing, preserve these facts verbatim:`,
    `Mode: ${modeLabel} | Phase: ${phase} | Feature: ${feature}`,
    activeAgents.length > 0 ? `Active subagents: ${activeAgents.map(a => `${a.role}(${a.id})`).join(", ")}` : "",
    filesModified.length > 0 ? `Files modified: ${filesModified.join(", ")}` : "",
    checkpoint.worker_prompt_files?.length > 1
      ? `Worker prompt files: ${checkpoint.worker_prompt_files.join(", ")}`
      : (checkpoint.worker_prompt_file ? `Worker prompt file: ${checkpoint.worker_prompt_file}` : ""),
    `A checkpoint and handoff were saved (stateDir: ${stateDir}, handoffsDir: ${handoffsDir}); check session state with state-bridge.cjs read.`,
    mode === "mr.beads" ? `Next step after compaction: check beads_village ls(status="ready") for next work.` : `Next step after compaction: continue the Mr.Fast workflow.`,
  ].filter(Boolean).join("\n");
}
