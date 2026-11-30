#!/usr/bin/env node

/**
 * oh-my-beads subagent tracker — SubagentStart hook handler.
 *
 * Tracks spawned sub-agents in subagent-tracking.json (system-level state).
 * Records role, pid, started time, expected deliverables.
 *
 * SubagentStop is handled by subagent-stop.mjs (see hooks.json).
 *
 * Usage:
 *   SubagentStart: node run.cjs subagent-tracker.mjs
 */

import { join } from "path";
import { resolveStateDir } from "./state-tools/resolve-state-dir.mjs";
import { readJson, writeJsonAtomic, hookOutput, stripAgentPrefix } from "./helpers.mjs";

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

// --- Helpers ---
function detectRole(data) {
  // Documented SubagentStart field: agent_type (plugin agents: "oh-my-beads:scout")
  const stripped = stripAgentPrefix(data.agent_type);
  if (stripped) {
    if (KNOWN_ROLES.includes(stripped)) return stripped;
  }
  return "unknown";
}

// --- Main ---
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", () => {
  let data;
  try {
    data = JSON.parse(input.trim());
  } catch {
    hookOutput("SubagentStart", null);
    return;
  }

  const directory = data.cwd || process.cwd();
  const { stateDir } = resolveStateDir(directory, data);
  const trackingFile = join(stateDir, "subagent-tracking.json");

  const role = detectRole(data);
  const agentId = data.agent_id ?? `${role}-${Date.now()}`;

  // Load or create tracking state
  let tracking = readJson(trackingFile) || { agents: [] };

  const entry = {
    id: agentId,
    role,
    started_at: new Date().toISOString(),
    status: "running",
    expected_deliverables: ROLE_DESCRIPTIONS[role] ?? "unknown",
  };

  // Avoid duplicates
  tracking.agents = tracking.agents.filter(a => a.id !== agentId);
  tracking.agents.push(entry);
  writeJsonAtomic(trackingFile, tracking);

  hookOutput("SubagentStart",
    `[oh-my-beads] Subagent started: ${role} (${agentId}). ` +
    `Expected: ${entry.expected_deliverables}`
  );
});
