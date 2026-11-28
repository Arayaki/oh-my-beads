#!/usr/bin/env node

/**
 * oh-my-beads consolidated SubagentStop handler.
 *
 * 1. Update subagent-tracking.json (mark agent as stopped)
 * 2. Verify deliverables by role (Scout → CONTEXT.md, Architect → plan, etc.)
 * 3. If deliverables are missing: emit {decision:"block", reason} — this keeps the
 *    subagent running and delivers `reason` as its next instruction.
 *    On success: print nothing (additionalContext would ALSO keep the subagent running).
 *
 * Input (documented SubagentStop fields): stop_hook_active, agent_id, agent_type,
 * agent_transcript_path, last_assistant_message, plus common fields (cwd, session_id).
 * Output (stdout JSON): only on missing deliverables.
 *
 * Loop guard: when stop_hook_active is true the subagent is already continuing because
 * of a stop hook, so we never block again.
 */

import { readFileSync, existsSync, readdirSync } from "fs";
import { join } from "path";
import { resolveStateDir, getArtifactsDir, getProjectStateRoot } from "./state-tools/resolve-state-dir.mjs";
import { readJson, writeJsonAtomic, stopBlockOutput, stripAgentPrefix } from "./helpers.mjs";

// --- Role deliverables (from subagent-tracker) ---
const ROLE_DELIVERABLES = {
  scout: {
    files: ["history/*/CONTEXT.md"],
    description: "CONTEXT.md with locked decisions",
  },
  "fast-scout": {
    messages: true,
    description: "Analysis summary with root cause and affected files",
  },
  architect: {
    files: ["plans/plan.md"],
    description: "Implementation plan or bead decomposition",
  },
  worker: {
    messages: true,
    description: "Bead completion message to Master via msg()",
  },
  reviewer: {
    messages: true,
    description: "Review verdict (PASS/MINOR/FAIL) message to Master",
  },
};

// --- Detailed deliverable checks ---
function resolveStateFile(dir, filename) {
  const systemPath = join(getProjectStateRoot(dir), filename);
  if (existsSync(systemPath)) return systemPath;
  const legacyPath = join(dir, ".oh-my-beads", "state", filename);
  if (existsSync(legacyPath)) return legacyPath;
  return systemPath;
}

function safeReadJson(path) {
  try {
    if (!existsSync(path)) return null;
    return JSON.parse(readFileSync(path, "utf8"));
  } catch { return null; }
}

const EXPECTATIONS = {
  scout: {
    checks: [
      {
        name: "CONTEXT.md exists",
        check: (dir, feature) => {
          if (feature) {
            return existsSync(join(dir, ".oh-my-beads", "history", feature, "CONTEXT.md"));
          }
          const historyDir = join(dir, ".oh-my-beads", "history");
          if (!existsSync(historyDir)) return false;
          const entries = readdirSync(historyDir, { withFileTypes: true });
          return entries.some(e =>
            e.isDirectory() && existsSync(join(historyDir, e.name, "CONTEXT.md"))
          );
        },
      },
      {
        name: "CONTEXT.md has locked decisions",
        check: (dir, feature) => {
          const historyDir = join(dir, ".oh-my-beads", "history");
          if (!existsSync(historyDir)) return false;
          const entries = readdirSync(historyDir, { withFileTypes: true });
          for (const e of entries) {
            if (!e.isDirectory()) continue;
            const ctxFile = join(historyDir, e.name, "CONTEXT.md");
            if (!existsSync(ctxFile)) continue;
            const content = readFileSync(ctxFile, "utf8");
            if (/D\d+\s*[:—–-]/m.test(content)) return true;
          }
          return false;
        },
      },
    ],
  },

  "fast-scout": {
    checks: [
      {
        name: "Analysis summary delivered",
        check: (_dir, _feature, _agentId, ctx) => hasFinalMessage(ctx),
      },
    ],
  },

  architect: {
    checks: [
      {
        name: "Plan file exists",
        check: (dir) => {
          const artifacts = getArtifactsDir(dir);
          return existsSync(join(artifacts, "plans", "plan.md"))
            || existsSync(join(artifacts, "plan.md"));
        },
      },
    ],
  },

  worker: {
    checks: [
      {
        name: "Tool tracking shows file modifications",
        check: (dir) => {
          const trackingFile = resolveStateFile(dir, "tool-tracking.json");
          const tracking = safeReadJson(trackingFile);
          return tracking?.files_modified?.length > 0;
        },
      },
    ],
  },

  reviewer: {
    checks: [
      {
        name: "Review verdict delivered",
        check: (_dir, _feature, _agentId, ctx) => hasFinalMessage(ctx),
      },
    ],
  },
};

/** Subagent produced a closing message (documented `last_assistant_message`). */
function hasFinalMessage(ctx) {
  return typeof ctx?.lastMessage === "string" && ctx.lastMessage.trim().length > 0;
}

// --- Helpers ---
const KNOWN_ROLES = new Set(["fast-scout", "scout", "architect", "worker", "reviewer", "master", "executor", "explorer", "verifier"]);

/** Role from documented `agent_type` ("oh-my-beads:worker" → "worker"). */
function detectRole(data) {
  const name = stripAgentPrefix(data.agent_type);
  return name && KNOWN_ROLES.has(name) ? name : "unknown";
}

function verifyDeliverables(directory, role, agentId, featureSlug, ctx) {
  const expectations = EXPECTATIONS[role];
  if (!expectations) {
    return { verified: true, checks: [{ name: "no expectations defined", passed: true, detail: `Role '${role}' has no deliverable checks` }] };
  }

  const results = expectations.checks.map(c => {
    try {
      const passed = c.check(directory, featureSlug, agentId, ctx);
      return { name: c.name, passed, detail: passed ? "OK" : "NOT FOUND" };
    } catch (err) {
      return { name: c.name, passed: false, detail: `Error: ${err.message}` };
    }
  });

  return { verified: results.every(r => r.passed), checks: results };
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
    return; // nothing to verify; print nothing → subagent stops normally
  }

  const directory = data.cwd || process.cwd();
  const { stateDir } = resolveStateDir(directory, data);
  const trackingFile = join(stateDir, "subagent-tracking.json");

  const role = detectRole(data);
  const agentId = data.agent_id ?? `${role}-${Date.now()}`;

  // 1. Update subagent tracking state
  const tracking = readJson(trackingFile) || { agents: [] };
  const agent = tracking.agents.find(a => a.id === agentId);
  if (agent) {
    agent.status = "stopped";
    agent.stopped_at = new Date().toISOString();
    writeJsonAtomic(trackingFile, tracking);
  }

  // Loop guard: already continuing because of a stop hook → never block again.
  if (data.stop_hook_active === true) return;

  // Deliverables are only enforced for OMB roles inside an active OMB session.
  const session = readJson(join(stateDir, "session.json"));
  if (!session?.active || role === "unknown") return;
  const featureSlug = session.feature_slug ?? null;

  // 2. Collect missing deliverables from file-based checks
  const warnings = [];
  const expected = ROLE_DELIVERABLES[role];

  if (expected?.files) {
    for (const glob of expected.files) {
      const baseDir = getArtifactsDir(directory);
      const parts = glob.split("/");
      let checkPath = baseDir;
      let found = false;

      for (const part of parts) {
        if (part === "*") {
          if (existsSync(checkPath)) {
            try {
              const entries = readdirSync(checkPath, { withFileTypes: true });
              for (const entry of entries) {
                if (entry.isDirectory()) {
                  const candidatePath = join(checkPath, entry.name, parts.slice(parts.indexOf("*") + 1).join("/"));
                  if (existsSync(candidatePath)) {
                    found = true;
                    break;
                  }
                }
              }
            } catch { /* ignore */ }
          }
          break;
        } else {
          checkPath = join(checkPath, part);
        }
      }

      if (!parts.includes("*")) {
        found = existsSync(checkPath);
      }

      if (!found) {
        warnings.push(`Missing expected deliverable: ${glob}`);
      }
    }
  }

  // 3. Detailed deliverable verification
  const verification = verifyDeliverables(directory, role, agentId, featureSlug, {
    lastMessage: data.last_assistant_message,
    transcriptPath: data.agent_transcript_path,
  });
  for (const check of verification.checks.filter(c => !c.passed)) {
    warnings.push(`Deliverable check failed: ${check.name} (${check.detail})`);
  }

  // 4. Block only when something is missing; print nothing on success.
  if (warnings.length > 0) {
    stopBlockOutput(
      `[oh-my-beads] Subagent ${role} (${agentId}) is not done yet:\n` +
      `${warnings.map(w => `  - ${w}`).join("\n")}\n` +
      `Produce the missing deliverables before finishing.`
    );
  }
});
