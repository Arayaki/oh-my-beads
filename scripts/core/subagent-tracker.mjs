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

const HOOK_EVENT = "SubagentStart";

// --- Expected deliverable descriptions per role ---
const ROLE_DESCRIPTIONS = {
  scout: "CONTEXT.md with locked decisions",
  "fast-scout": "Analysis summary with root cause and affected files",
  architect: "Implementation plan or bead decomposition",
  worker: "HANDBACK: Engineer DONE and [DONE] <id> message to Master",
  reviewer: "HANDBACK: Reviewer APPROVE|FINDINGS and [APPROVE]|[FINDINGS] <id> message to Master",
  // Reviewer dispositions on their own agent files share the Reviewer handback (W1).
  verifier: "HANDBACK: Reviewer APPROVE|FINDINGS and [APPROVE]|[FINDINGS] <id> message to Master",
  "code-reviewer": "HANDBACK: Reviewer APPROVE|FINDINGS and [APPROVE]|[FINDINGS] <id> message to Master",
  "security-reviewer": "HANDBACK: Reviewer APPROVE|FINDINGS and [APPROVE]|[FINDINGS] <id> message to Master",
  "test-engineer": "HANDBACK: TestEngineer DONE",
};

const KNOWN_ROLES = [
  "fast-scout", "scout", "architect", "worker", "reviewer", "master", "executor", "explorer", "verifier",
  "code-reviewer", "security-reviewer", "test-engineer", "supervisor",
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
  const agentId = input.agent_id ?? `${role}-${host.now()}`;

  // Load or create tracking state
  const tracking = readJson(trackingFile) || { agents: [] };

  const entry = {
    id: agentId,
    role,
    started_at: new Date(host.now()).toISOString(),
    status: "running",
    expected_deliverables: ROLE_DESCRIPTIONS[role] ?? "unknown",
  };
  const workflow = workflowEntry(identity);
  if (workflow) entry.workflow = workflow;

  // Avoid duplicates
  tracking.agents = tracking.agents.filter(a => a.id !== agentId);
  tracking.agents.push(entry);
  writeJsonAtomic(trackingFile, tracking, host);

  return buildHookOutput(HOOK_EVENT,
    `[oh-my-beads] Subagent started: ${role} (${agentId}). ` +
    `Expected: ${entry.expected_deliverables}`
  );
}
