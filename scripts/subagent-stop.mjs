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

import { readFileSync, existsSync, readdirSync, openSync, readSync, closeSync } from "fs";
import { join } from "path";
import { resolveStateDir, getArtifactsDir, getProjectStateRoot } from "./state-tools/resolve-state-dir.mjs";
import { readJson, writeJsonAtomic, stopBlockOutput, stripAgentPrefix, isRegularFile } from "./helpers.mjs";
import { readReview, updateReview } from "./review-state.mjs";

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
    description: "HANDBACK: Engineer DONE and [DONE] <id> message to Master",
  },
  reviewer: {
    messages: true,
    description: "HANDBACK: Reviewer APPROVE|FINDINGS and [APPROVE]|[FINDINGS] <id> message to Master",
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
    if (!isRegularFile(path)) return null;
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
            if (!isRegularFile(ctxFile)) continue; // a FIFO would block the read for ever (row 24)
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
        check: (dir, _feature, _agentId, ctx) => {
          // PR-19: a Worker that hands back BLOCKED or REOPEN_REQUEST may have written nothing.
          const hb = parseHandback(ctx?.lastMessage);
          if (hb && hb.result !== "DONE") return true;
          // BUG-5: the tracker writes tool-tracking.json into the session state dir, so read it there.
          // shortcut: the tracker is session-wide, not per agent. A second Worker passes when the first
          // one wrote files. Upgrade by recording the agent id per modified file.
          const trackingFile = ctx?.stateDir ? join(ctx.stateDir, "tool-tracking.json") : resolveStateFile(dir, "tool-tracking.json");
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
const KNOWN_ROLES = new Set([
  "fast-scout", "scout", "architect", "worker", "reviewer", "master", "executor", "explorer", "verifier",
  "code-reviewer", "security-reviewer", "test-engineer", "supervisor",
]);

// --- Handback block (spec W1) ---
const HANDBACK_RE = /^HANDBACK: (Engineer|Architect|Reviewer|Scout|TestEngineer|TestcaseAuthor) (DONE|APPROVE|FINDINGS|REOPEN_REQUEST|DEPENDENCY_REQUEST|BLOCKED)\s*$/gm;
const REVIEWER_ROLES = new Set(["reviewer", "verifier", "code-reviewer", "security-reviewer"]);
// Exempt from the handback check: explorer, master, executor and fast-scout (Mr.Fast), and the Supervisor.
const HANDBACK_EXEMPT = new Set(["explorer", "master", "executor", "fast-scout", "supervisor", "unknown"]);
const CMD_LINE_RE = /=> exit \d+/;

/** Last matching header line of the final message, or null. */
function parseHandback(text) {
  if (typeof text !== "string") return null;
  let last = null;
  for (const m of text.matchAll(HANDBACK_RE)) last = { disposition: m[1], result: m[2], index: m.index + m[0].length };
  if (!last) return null;
  const body = text.slice(last.index);
  const field = (name) => {
    const fm = new RegExp(`^${name}:[ \\t]*(.*)$`, "m").exec(body);
    return fm ? fm[1].trim() : null;
  };
  // A field block runs from its key line to the next `Key:` line (list items start "- ").
  const block = (name) => {
    const re = new RegExp(`^${name}:[ \\t]*(.*)$`, "m");
    const fm = re.exec(body);
    if (!fm) return null;
    const rest = body.slice(fm.index + fm[0].length);
    const next = /^[A-Z][A-Za-z-]*:/m.exec(rest);
    return (fm[1] + "\n" + (next ? rest.slice(0, next.index) : rest)).trim();
  };
  return { ...last, field, block };
}

/** Handback rules of W1. Returns a list of problems (empty = ok). */
function handbackProblems(role, hb, mode) {
  const header = 'HANDBACK: header missing or invalid. End your final message with a line "HANDBACK: <Disposition> <RESULT>" (see W1).';
  if (!hb) return [header];
  const reviewerDisp = hb.disposition === "Reviewer";
  const allowed = reviewerDisp
    ? ["APPROVE", "FINDINGS", "REOPEN_REQUEST", "DEPENDENCY_REQUEST", "BLOCKED"]
    : ["DONE", "REOPEN_REQUEST", "DEPENDENCY_REQUEST", "BLOCKED"];
  if (!allowed.includes(hb.result)) return [header];
  const problems = [];
  const counts = hb.field("Counts");
  const countsOk = counts !== null && /P1=\d+\s+P2=\d+\s+P3=\d+/.test(counts);
  if (reviewerDisp && hb.result === "APPROVE" && !(countsOk && /P1=0\b/.test(counts))) {
    problems.push("HANDBACK: Reviewer APPROVE needs \"Counts: P1=0 P2=<n> P3=<n>\".");
  }
  if (reviewerDisp && hb.result === "FINDINGS" && !countsOk) {
    problems.push("HANDBACK: Reviewer FINDINGS needs \"Counts: P1=<n> P2=<n> P3=<n>\".");
  }
  if (reviewerDisp && (hb.result === "APPROVE" || hb.result === "FINDINGS") && ["review", "batch", "specialist", "learnings"].includes(mode)) {
    if (hb.field("Bead") === null && hb.field("Phase-Review") === null) {
      problems.push("HANDBACK: Reviewer handback needs \"Bead:\" or \"Phase-Review:\".");
    }
  }
  if (role === "verifier" && reviewerDisp && (hb.result === "APPROVE" || hb.result === "FINDINGS")) {
    if (!CMD_LINE_RE.test(hb.block("Commands") || "")) {
      problems.push('HANDBACK: verifier needs at least one "Commands:" line "<cmd> => exit <n>".');
    }
  }
  if (hb.disposition === "Engineer" && hb.result === "DONE") {
    if (hb.block("Commands") === null || !CMD_LINE_RE.test(hb.block("Commands"))) {
      problems.push('HANDBACK: Engineer DONE needs "Commands:" with at least one "<cmd> => exit <n>" line.');
    }
    const c = hb.field("Checks-After-Last-Write");
    if (c !== "yes" && c !== "no") problems.push('HANDBACK: Engineer DONE needs "Checks-After-Last-Write: yes|no".');
  }
  return problems;
}

/** `MODE: <x>` label of the spawn prompt, read from the first lines of the agent transcript. */
function readSpawnMode(path) {
  try {
    if (!path || !existsSync(path)) return null;
    const fd = openSync(path, "r");
    const buf = Buffer.alloc(65536);
    const n = readSync(fd, buf, 0, buf.length, 0);
    closeSync(fd);
    const lines = buf.toString("utf8", 0, n).split("\n").slice(0, 5);
    for (const line of lines) {
      let obj; try { obj = JSON.parse(line); } catch { continue; }
      const strings = [];
      const walk = (v) => { if (typeof v === "string") strings.push(v); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
      walk(obj);
      // `MODE: x` label, or the Scout's `## Mode: Exploration|Synthesis` heading (same word, any case).
      for (const t of strings) { const m = /^(?:## )?MODE: (\S+)/im.exec(t); if (m) return m[1].toLowerCase(); }
    }
  } catch { /* unknown */ }
  return null;
}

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

/** Candidate and Counts of a Reviewer handback are checked against the stored bead record (facts only). */
function recordHandbackFacts(stateDir, hb) {
  if (hb.disposition !== "Reviewer") return;
  const bead = hb.field("Bead");
  if (!bead) return;
  const rec = readReview(stateDir, bead);
  if (!rec) return;
  const cand = hb.field("Candidate");
  const counts = hb.field("Counts");
  const issues = [];
  if (cand && cand !== "unreported" && rec.candidate && cand !== rec.candidate) issues.push("candidate-mismatch");
  const m = counts && /P1=(\d+)\s+P2=(\d+)\s+P3=(\d+)/.exec(counts);
  if (m) {
    const seats = Object.values(rec.seats_returned || {});
    const match = seats.some((r) => r.p1 === +m[1] && r.p2 === +m[2] && r.p3 === +m[3]);
    if (seats.length && !match) issues.push("counts-mismatch");
  }
  if (!issues.length) return;
  updateReview(stateDir, bead, (r) => {
    r.facts = r.facts || [];
    for (const f of issues) r.facts.push({ fact: f, detail: counts || cand || "", at: new Date().toISOString() });
  });
}

/**
 * BUG-3: a seat that hands back for a bead whose plan names it, but whose verdict never reached
 * reviews/<bead>.json this round, most likely sent it with SendMessage. Block once (stop_hook_active
 * ends the loop) and say which tool to use. Without `Bead:` (validate, batch, phase reviews) or
 * without a plan naming the seat there is nothing to check.
 */
function missingSeatVerdict(stateDir, role, hb) {
  if (hb.disposition !== "Reviewer" || !REVIEWER_ROLES.has(role)) return [];
  if (hb.result !== "APPROVE" && hb.result !== "FINDINGS") return [];
  const bead = hb.field("Bead");
  if (!bead) return [];
  const rec = readReview(stateDir, bead);
  if (!rec || !(rec.seats || []).includes(role) || rec.seats_returned?.[role]) return [];
  return [
    `No [${hb.result}] ${bead} verdict from ${role} was recorded for round ${rec.round}. A verdict is never sent with SendMessage. ` +
    'Send it with the beads-village msg tool (mcp__plugin_oh-my-beads_beads-village__msg for a plugin install, mcp__beads-village__msg for a project .mcp.json): ' +
    `subj "[${hb.result}] ${bead}", body with Seat, Round, Candidate, Counts. Then finish.`,
  ];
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
    if (typeof data.agent_transcript_path === "string") agent.transcript_path = data.agent_transcript_path;
    writeJsonAtomic(trackingFile, tracking);
  }

  // Loop guard: already continuing because of a stop hook → never block again.
  if (data.stop_hook_active === true) return;

  // Deliverables are only enforced for OMB roles inside an active OMB session.
  const session = readJson(join(stateDir, "session.json"));
  if (!session?.active || role === "unknown") return;
  const featureSlug = session.feature_slug ?? null;

  // B6: a Scout spawned in Exploration Mode returns questions; CONTEXT.md is the Synthesis deliverable.
  // No mode label (or any other mode) keeps the CONTEXT.md checks.
  const spawnMode = role === "scout" || role === "architect" ? readSpawnMode(data.agent_transcript_path) : null;
  const exploring = role === "scout" && spawnMode === "exploration";
  // B7: in planning modes the Architect returns the draft plan in its message; Master writes plan.md after Gate 2.
  const draftPlan = role === "architect" && (spawnMode === "planning" || spawnMode === "planning-revision");

  // 2. Collect missing deliverables from file-based checks
  const warnings = [];
  const expected = exploring || draftPlan ? null : ROLE_DELIVERABLES[role];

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
  if (draftPlan && !hasFinalMessage({ lastMessage: data.last_assistant_message })) {
    warnings.push("Deliverable check failed: draft plan in the final message (NOT FOUND)");
  } else if (!exploring && !draftPlan) {
    const verification = verifyDeliverables(directory, role, agentId, featureSlug, {
      lastMessage: data.last_assistant_message,
      transcriptPath: data.agent_transcript_path,
      stateDir,
    });
    for (const check of verification.checks.filter(c => !c.passed)) {
      warnings.push(`Deliverable check failed: ${check.name} (${check.detail})`);
    }
  }

  // 3b. Handback block (W1): Mr.Beads sessions only, Peers only.
  if (session.mode === "mr.beads" && !HANDBACK_EXEMPT.has(role)) {
    const hb = parseHandback(data.last_assistant_message);
    const mode = hb ? readSpawnMode(data.agent_transcript_path) : null;
    warnings.push(...handbackProblems(role, hb, mode));
    if (hb) {
      try { recordHandbackFacts(stateDir, hb); } catch { /* facts are best effort */ }
      try { warnings.push(...missingSeatVerdict(stateDir, role, hb)); } catch { /* best effort */ }
    }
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
