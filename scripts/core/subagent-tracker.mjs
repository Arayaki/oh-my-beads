/**
 * oh-my-beads core — subagent tracker (pi port P1.2).
 *
 * SubagentStart: records one tracked sub-agent in subagent-tracking.json so a
 * later compaction checkpoint, Supervisor run or Master prompt can see who was
 * running, in which role, and what deliverable it owes.
 *
 * Core contract (plan §4, CONTRACTS.md C1):
 *  - no stdin, no stdout, no process exit: `handle(input, host)` returns the hook
 *    output object and the CC shell (scripts/subagent-tracker.mjs) prints it with
 *    `printOutput(await handle(...), host)`. The pi adapter owns its own wiring.
 *  - `input` is the parsed hook payload, or `null` when the shell could not parse
 *    its stdin. `null` is the old parse-failure path: the empty SubagentStart
 *    notice, nothing written.
 *  - every process-shaped value comes from `host` (host.now for timestamps,
 *    host.projectDir for the cwd fallback, host.env through resolveStateDir).
 *  - C1 workflow identity is additive. When the shell supplies an identity object
 *    on the payload (`input.workflow`) with `{workflowId, role, peerId,
 *    runId, index, generation, rootEpoch, parentId}`, the tracking entry records
 *    it under `workflow` and `identity.role` is the fallback role. No CC hook
 *    supplies one, so a CC tracking entry stays byte-identical to before P1.2.
 *
 * SubagentStop is a different hook (subagent-stop.mjs); this core only sees starts.
 */

import { join } from "path";
import { trackingStateDir } from "./workflow.mjs";
import { readJson, writeJsonAtomic, buildHookOutput, stripAgentPrefix } from "../helpers.mjs";
import { getModelForRole } from "../config.mjs";
import { withLock } from "../review-state.mjs";
import { withLeaseSync } from "../workflow-lease.mjs";

const HOOK_EVENT = "SubagentStart";
const REVIEW_SEATS = new Set(["reviewer", "verifier", "code-reviewer", "security-reviewer"]);
const PENDING_SPAWN_TTL_MS = 5 * 60 * 1000;

// --- Expected deliverable descriptions per role ---
const ROLE_DESCRIPTIONS = {
  scout: "CONTEXT.md with locked decisions",
  "fast-scout": "BRIEF.md and analysis summary with root cause and affected files",
  architect: "Implementation plan or bead decomposition",
  worker: "HANDBACK: Engineer DONE and [DONE] <id> message to Master",
  executor: "Implementation report with modified files and verification results",
  reviewer: "HANDBACK: Reviewer APPROVE|FINDINGS and [APPROVE]|[FINDINGS] <id> message to Master",
  // Reviewer dispositions on their own agent files share the Reviewer handback (W1).
  verifier: "HANDBACK: Reviewer APPROVE|FINDINGS and [APPROVE]|[FINDINGS] <id> message to Master",
  "code-reviewer": "HANDBACK: Reviewer APPROVE|FINDINGS and [APPROVE]|[FINDINGS] <id> message to Master",
  "security-reviewer": "HANDBACK: Reviewer APPROVE|FINDINGS and [APPROVE]|[FINDINGS] <id> message to Master",
  "test-engineer": "HANDBACK: TestEngineer DONE",
  "testcase-author": "HANDBACK: TestcaseAuthor DONE with Bead and Cases",
};

const KNOWN_ROLES = [
  "fast-scout", "scout", "architect", "worker", "reviewer", "master", "executor", "explorer", "verifier",
  "code-reviewer", "security-reviewer", "test-engineer", "testcase-author", "supervisor",
];

// --- Identity (C1) ---

/** The optional C1 identity object, or null when the shell supplies none. */
function identityOf(input) {
  const identity = input?.workflow;
  return identity && typeof identity === "object" ? identity : null;
}

/** The identity fields worth keeping on a tracking entry (camel → snake). */
const WORKFLOW_FIELDS = [
  ["workflowId", "workflow_id"],
  ["peerId", "peer_id"],
  ["parentId", "parent_id"],
  ["runId", "run_id"],
  ["index", "index"],
  ["generation", "generation"],
  ["rootEpoch", "root_epoch"],
  // The parent-issued physical child session: a receipt binds only to this (C1/C2).
  ["localSessionId", "local_session_id"],
  ["sessionFile", "session_file"],
];

function workflowEntry(identity) {
  if (!identity) return null;
  const entry = {};
  for (const [from, to] of WORKFLOW_FIELDS) {
    const value = identity[from];
    if (value !== undefined && value !== null) entry[to] = value;
  }
  return Object.keys(entry).length > 0 ? entry : null;
}

// --- Helpers ---

/**
 * The role of the agent that just started.
 * `agent_type` is the documented SubagentStart field (plugin agents:
 * "oh-my-beads:scout"); the C1 identity's `role` is the fallback when a shell
 * reports no agent_type.
 */
function detectRole(data, identity) {
  const fromAgentType = stripAgentPrefix(data.agent_type);
  if (fromAgentType && KNOWN_ROLES.includes(fromAgentType)) return fromAgentType;
  const fromIdentity = stripAgentPrefix(identity?.role);
  if (fromIdentity && KNOWN_ROLES.includes(fromIdentity)) return fromIdentity;
  return "unknown";
}

function extractSeatBinding(input, identity, role) {
  const b = (input.binding && typeof input.binding === "object" ? input.binding : null)
    ?? (identity?.binding && typeof identity.binding === "object" ? identity.binding : null);
  if (b && (b.bead !== undefined || b.mode !== undefined || b.round !== undefined)) {
    return {
      bead: b.bead ?? null,
      round: b.round ?? null,
      mode: typeof b.mode === "string" ? b.mode.trim().toLowerCase() : null,
    };
  }
  if (input.bead !== undefined || input.mode !== undefined || input.round !== undefined) {
    return {
      bead: input.bead ?? null,
      round: input.round ?? null,
      mode: typeof input.mode === "string" ? input.mode.trim().toLowerCase() : null,
    };
  }
  if (REVIEW_SEATS.has(role) && typeof input.prompt === "string") {
    const hasPhase = /^\s*PHASE-REVIEW:/m.test(input.prompt);
    const beadM = /^\s*BEAD:\s*(\S+)/m.exec(input.prompt);
    const modeM = /^\s*MODE:\s*(\S+)/im.exec(input.prompt);
    const roundM = /^\s*ROUND:\s*(\d+)\s*$/m.exec(input.prompt);
    if (beadM || hasPhase || modeM || roundM) {
      const bead = (!hasPhase && beadM) ? beadM[1] : null;
      const mode = modeM ? modeM[1].trim().toLowerCase() : (hasPhase ? "phase-review" : (bead ? "review" : null));
      const round = roundM ? parseInt(roundM[1], 10) : (bead || hasPhase ? 1 : null);
      return { bead, round, mode };
    }
  }
  return null;
}

// --- Main ---

/**
 * @param {object|null} input — parsed SubagentStart payload, null when unparseable
 * @param {object} host — scripts/core/host.mjs host (ccHost() or piHost())
 * @returns {object} the SubagentStart hook output object (the shell prints it)
 */
export async function handle(input, host) {
  // Unparseable stdin: the empty SubagentStart notice, no state written.
  if (!input || typeof input !== "object") return buildHookOutput(HOOK_EVENT, null);

  // R2-P1-2: the tracking entry belongs to the workflow. On pi a bound peer's
  // entry lands in its root's workflow store, not in the peer's own physical
  // session; an unbound pi caller records nothing. CC keeps its session dir.
  const stateDir = trackingStateDir(input, host);
  if (!stateDir) return buildHookOutput(HOOK_EVENT, null);
  const trackingFile = join(stateDir, "subagent-tracking.json");

  const identity = identityOf(input);
  const role = detectRole(input, identity);
  const nowMs = host.now();
  const nowIso = new Date(nowMs).toISOString();
  const agentId = input.agent_id ?? `${role}-${nowMs}`;
  const directBinding = extractSeatBinding(input, identity, role);

  const explicitModel = typeof input.model === "string" && input.model.trim() ? input.model.trim() : null;
  const entry = {
    id: agentId,
    role,
    model: explicitModel ?? getModelForRole(role, host),
    started_at: nowIso,
    status: "running",
    expected_deliverables: ROLE_DESCRIPTIONS[role] ?? "unknown",
  };
  const workflow = workflowEntry(identity);
  if (workflow) entry.workflow = workflow;

  // AUD-09: lock subagent-tracking.json RMW, preserve started_at/transcript_path on resume,
  // and bind review seat (bead, round, mode) from input or pending_spawns.
  // AUD-25: on pi, acquire workflow.lease around subagent-tracking.json mutations to maintain
  // mutual exclusion with peer receipt checks in post-tool-verifier.mjs.
  const writeTracking = () => withLock(join(stateDir, "subagent-tracking.lock"), () => {
    const tracking = readJson(trackingFile) || { agents: [] };
    if (!Array.isArray(tracking.agents)) tracking.agents = [];

    const existing = tracking.agents.find(a => a.id === agentId);
    if (existing) {
      if (existing.started_at) entry.started_at = existing.started_at;
      if (!explicitModel && typeof existing.model === "string" && existing.model.trim()) entry.model = existing.model;
      if (typeof existing.transcript_path === "string") entry.transcript_path = existing.transcript_path;
      if (existing.bead !== undefined) entry.bead = existing.bead;
      if (existing.round !== undefined) entry.round = existing.round;
      if (existing.mode !== undefined) entry.mode = existing.mode;
    }
    if (typeof input.agent_transcript_path === "string") {
      entry.transcript_path = input.agent_transcript_path;
    }

    let binding = directBinding;
    if (role !== "unknown" && Array.isArray(tracking.pending_spawns)) {
      tracking.pending_spawns = tracking.pending_spawns.filter((p) => {
        if (!p || typeof p !== "object") return false;
        const ts = Date.parse(p.at);
        return !Number.isFinite(ts) || (nowMs - ts) <= PENDING_SPAWN_TTL_MS;
      });
      const idx = tracking.pending_spawns.findIndex((p) => p.role === role);
      if (idx >= 0) {
        const [matched] = tracking.pending_spawns.splice(idx, 1);
        if (!explicitModel && typeof matched.model === "string" && matched.model.trim()) {
          entry.model = matched.model.trim();
        }
        if (!binding && REVIEW_SEATS.has(role) && (matched.bead !== undefined || matched.round !== undefined || matched.mode !== undefined)) {
          binding = { bead: matched.bead ?? null, round: matched.round ?? null, mode: matched.mode ?? null };
        }
      }
      if (tracking.pending_spawns.length === 0) delete tracking.pending_spawns;
    }
    if (binding) {
      if (binding.bead !== undefined) entry.bead = binding.bead;
      if (binding.round !== undefined) entry.round = binding.round;
      if (binding.mode !== undefined) entry.mode = binding.mode;
    }

    // Avoid duplicates
    tracking.agents = tracking.agents.filter(a => a.id !== agentId);
    tracking.agents.push(entry);
    writeJsonAtomic(trackingFile, tracking, host);
  }, { now: host?.now, tries: 25, waitMs: 15 });

  if (host?.kind === "pi") {
    withLeaseSync(stateDir, writeTracking, { pid: host?.pid, create: true });
  } else {
    writeTracking();
  }

  return buildHookOutput(HOOK_EVENT,
    `[oh-my-beads] Subagent started: ${role} (${agentId}). ` +
    `Expected: ${entry.expected_deliverables}`
  );
}
