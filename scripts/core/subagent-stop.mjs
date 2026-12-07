/**
 * oh-my-beads core — SubagentStop (pi port P1.5).
 *
 * 1. Update subagent-tracking.json (mark agent as stopped)
 * 2. Verify deliverables by role (Scout → CONTEXT.md, Architect → plan, etc.)
 * 3. If deliverables are missing: block — this keeps the subagent running and
 *    delivers `reason` as its next instruction.
 *    On success: return `null` (the CC shell prints nothing: an additionalContext
 *    would ALSO keep the subagent running).
 *
 * Two host branches, one rule set:
 *
 *  - **CC (`host.kind !== "pi"`)** keeps today's behavior byte for byte, including
 *    the *write-before-validation* ordering (CONTRACTS C6): the tracking entry is
 *    marked `stopped` before the handback is looked at, and a bad handback only
 *    adds a block reason.
 *  - **pi** validates first and accounts after (`handlePi`): a rejected first
 *    handback leaves the final `stopped` accounting pending, one same-session
 *    correction is allowed, and a second rejection is terminal `BLOCKED`. The
 *    output is a plain result (`{account, warnings, handback}`), never a child
 *    continuation — the parent owns the correction (CONTRACTS C6, P3.5).
 *
 * The handback rule set is the pure `validateHandback(text, assignedRole,
 * verifiedMode, binding)` (CONTRACTS C6): a role/mode pair that the assignment
 * states, plus optional parent-issued binding facts (bead, round, seat, candidate/
 * digest, Counts). Nothing here infers a mode: on CC the `MODE:` label is read
 * through the one transcript seam, on pi the mode is the trusted spawn-mode
 * metadata the adapter passes (role, mode and binding all come from the pi side's
 * own record of the spawn — the pi API — so no transcript is read on pi at all).
 *
 * `readSpawnMode()` is the only place in this core that touches a transcript, and
 * it does so through `readTranscript()` from `./host.mjs` (the single seam of
 * plan §P1). A core never reads stdin, stdout or process state (no `process` object,
 * no `console`): the shell owns all of that.
 */

import { readFileSync, existsSync, readdirSync } from "fs";
import { join } from "path";
import { resolveStateDir, getArtifactsDir, getProjectStateRoot } from "../state-tools/resolve-state-dir.mjs";
import { readJson, writeJsonAtomic, buildStopBlockOutput, stripAgentPrefix, isRegularFile } from "../helpers.mjs";
import { readReview, readAllReviews, updateReview, updateHealth, withLock } from "../review-state.mjs";
import { processMemoryAndFeedbackTags } from "./post-tool-verifier.mjs";
import { withLeaseSync } from "../workflow-lease.mjs";
import { readTranscript } from "./host.mjs";
import { workflowSelection, workflowIdentityOf } from "./workflow.mjs";

// --- Role deliverables (from subagent-tracker) ---
const ROLE_DELIVERABLES = {
  scout: {
    files: ["history/*/CONTEXT.md"],
    description: "CONTEXT.md with locked decisions",
  },
  "fast-scout": {
    messages: true,
    description: "Structured inline brief (## Brief / ## Analysis or Root cause:) with affected files and fix plan",
  },
  architect: {
    files: ["plans/plan.md"],
    description: "Implementation plan or bead decomposition",
  },
  worker: {
    messages: true,
    description: "HANDBACK: Engineer DONE and [DONE] <id> message to Master",
  },
  "test-engineer": {
    messages: true,
    description: "HANDBACK: TestEngineer DONE and [DONE] <id> message to Master",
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
          if (feature) {
            const ctxFile = join(historyDir, feature, "CONTEXT.md");
            if (!isRegularFile(ctxFile)) return false;
            return /D\d+\s*[:—–-]/m.test(readFileSync(ctxFile, "utf8"));
          }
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
        name: "Structured inline brief delivered",
        check: (_dir, _feature, _agentId, ctx) =>
          hasFinalMessage(ctx) && /##\s*(?:Brief|Analysis)|Root cause:/i.test(ctx.lastMessage),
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
        check: (dir, _feature, agentId, ctx) => {
          // PR-19: a Worker that hands back BLOCKED or REOPEN_REQUEST may have written nothing.
          const hb = parseHandback(ctx?.lastMessage);
          if (hb && hb.result !== "DONE") return true;
          // BUG-5: the tracker writes tool-tracking.json into the session state dir, so read it there.
          // shortcut: the tracker is session-wide, not per agent. A second Worker passes when the first
          // one wrote files. Upgrade by recording the agent id per modified file.
          const trackingFile = ctx?.stateDir ? join(ctx.stateDir, "tool-tracking.json") : resolveStateFile(dir, "tool-tracking.json");
          const tracking = safeReadJson(trackingFile);
          const modified = (tracking?.files_modified || []).filter(
            (f) => typeof f === "string" && !/(?:^|[\\/])\.oh-my-beads[\\/]/.test(f)
          );
          if (modified.length > 0) return true;
          if (ctx?.stateDir) {
            const reviews = readAllReviews(ctx.stateDir);
            for (const rec of reviews) {
              for (const w of rec?.writes || []) {
                if (w?.path && !/(?:^|[\\/])\.oh-my-beads[\\/]/.test(w.path)) {
                  if (!agentId || !w.agent_id || w.agent_id === agentId || w.peer_session) return true;
                }
              }
            }
          }
          return false;
        },
      },
    ],
  },

  "test-engineer": {
    checks: [
      {
        name: "Tool tracking shows test file modifications",
        check: (dir, _feature, agentId, ctx) => {
          const hb = parseHandback(ctx?.lastMessage);
          if (hb && hb.result !== "DONE") return true;
          const trackingFile = ctx?.stateDir ? join(ctx.stateDir, "tool-tracking.json") : resolveStateFile(dir, "tool-tracking.json");
          const tracking = safeReadJson(trackingFile);
          const isTestPath = (f) => typeof f === "string" && (/\.(?:test|spec)\.[^/\\]+$/.test(f) || /(?:^|[/\\])(?:tests?|__tests__)[/\\]/.test(f));
          const modified = (tracking?.files_modified || []).filter(isTestPath);
          if (modified.length > 0) return true;
          if (ctx?.stateDir) {
            const reviews = readAllReviews(ctx.stateDir);
            for (const rec of reviews) {
              for (const w of rec?.writes || []) {
                if (isTestPath(w?.path) && (!agentId || !w.agent_id || w.agent_id === agentId || w.peer_session)) return true;
              }
            }
          }
          return false;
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
  "code-reviewer", "security-reviewer", "test-engineer", "testcase-author", "supervisor",
]);

// --- Handback block (spec W1) ---
const HANDBACK_RE = /^HANDBACK: (Engineer|Architect|Reviewer|Scout|TestEngineer|TestcaseAuthor) (DONE|APPROVE|FINDINGS|REOPEN_REQUEST|DEPENDENCY_REQUEST|BLOCKED)\s*$/gm;
const REVIEWER_ROLES = new Set(["reviewer", "verifier", "code-reviewer", "security-reviewer"]);
const ROLE_ALLOWED_DISPOSITIONS = {
  worker: ["Engineer"],
  scout: ["Scout"],
  explorer: ["Scout"],
  architect: ["Architect", "TestcaseAuthor"],
  reviewer: ["Reviewer"],
  verifier: ["Reviewer"],
  "code-reviewer": ["Reviewer"],
  "security-reviewer": ["Reviewer"],
  "test-engineer": ["TestEngineer"],
  "testcase-author": ["TestcaseAuthor"],
};
const NON_DONE_RESULTS = new Set(["BLOCKED", "REOPEN_REQUEST", "DEPENDENCY_REQUEST"]);
// Exempt from the handback check: explorer, master, executor and fast-scout (Mr.Fast), and the Supervisor.
const HANDBACK_EXEMPT = new Set(["explorer", "master", "executor", "fast-scout", "supervisor", "unknown"]);
const CMD_LINE_RE = /=> exit \d+/;
const CMD_EXIT_ZERO_RE = /=> exit 0\b/;
const CMD_NONZERO_RE = /=> exit [1-9]\d*\b/;
const commandsPassForApprove = (text) => CMD_EXIT_ZERO_RE.test(text || "") && !CMD_NONZERO_RE.test(text || "");
const RAW_MODE_RE = /(?:^|\\n|[\r\n]|")(?:##\s*)?MODE:\s*([A-Za-z0-9_-]+)/i;

/**
 * Last matching header line of the final message, or null. Pure: the one parser
 * of the W1 wire format (Appendix W), so the shell, the parent validator and the
 * tests all read a handback the same way.
 * @param {string|null|undefined} text — the exact host-bound final message
 * @returns {{disposition: string, result: string, index: number,
 *   field: (name: string) => string|null, block: (name: string) => string|null}|null}
 */
export function parseHandback(text) {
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
    const re2 = new RegExp(`^${name}:[ \\t]*(.*)$`, "m");
    const fm = re2.exec(body);
    if (!fm) return null;
    const rest = body.slice(fm.index + fm[0].length);
    const next = /^[A-Z][A-Za-z-]*:/m.exec(rest);
    return (fm[1] + "\n" + (next ? rest.slice(0, next.index) : rest)).trim();
  };
  return { ...last, field, block };
}

/** Handback rules of W1. Returns a list of problems (empty = ok). */
function handbackProblems(role, hb, mode, beadRisk = "") {
  const header = 'HANDBACK: header missing or invalid. End your final message with a line "HANDBACK: <Disposition> <RESULT>" (see W1).';
  if (!hb) return [header];
  const allowedDisps = ROLE_ALLOWED_DISPOSITIONS[role];
  if (allowedDisps && !allowedDisps.includes(hb.disposition)) {
    return [`HANDBACK: disposition "${hb.disposition}" is not allowed for role "${role}" (expected ${allowedDisps.join(" or ")}).`];
  }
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
  if (role === "reviewer" && reviewerDisp && mode === "review" && beadRisk === "R2" && (hb.result === "APPROVE" || hb.result === "FINDINGS")) {
    if (!CMD_LINE_RE.test(hb.block("Commands") || "")) {
      problems.push('HANDBACK: R2 reviewer needs at least one "Commands:" line "<cmd> => exit <n>".');
    }
  }
  if (hb.disposition === "Engineer" && hb.result === "DONE") {
    if (hb.block("Commands") === null || !CMD_LINE_RE.test(hb.block("Commands"))) {
      problems.push('HANDBACK: Engineer DONE needs "Commands:" with at least one "<cmd> => exit <n>" line.');
    }
    const c = hb.field("Checks-After-Last-Write");
    if (c !== "yes" && c !== "no") problems.push('HANDBACK: Engineer DONE needs "Checks-After-Last-Write: yes|no".');
  }
  if (hb.disposition === "TestEngineer" && hb.result === "DONE") {
    if (hb.block("Commands") === null || !CMD_LINE_RE.test(hb.block("Commands"))) {
      problems.push('HANDBACK: TestEngineer DONE needs "Commands:" with at least one "<cmd> => exit <n>" line.');
    }
    if (!(hb.block("Coverage") || "").trim()) {
      problems.push('HANDBACK: TestEngineer DONE needs "Coverage:".');
    }
  }
  if (hb.disposition === "TestcaseAuthor" && hb.result === "DONE") {
    if (!(hb.field("Bead") || "").trim()) {
      problems.push('HANDBACK: TestcaseAuthor DONE needs "Bead:".');
    }
    if (!(hb.block("Cases") || "").trim()) {
      problems.push('HANDBACK: TestcaseAuthor DONE needs "Cases:".');
    }
  }
  return problems;
}

/** Counts as `{p1,p2,p3}` from "P1=0 P2=1 P3=0" or an object, else null. */
function normCounts(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === "object") {
    const p1 = Number(value.p1 ?? value.P1);
    const p2 = Number(value.p2 ?? value.P2);
    const p3 = Number(value.p3 ?? value.P3);
    return [p1, p2, p3].every(Number.isInteger) ? { p1, p2, p3 } : null;
  }
  const m = /P1=(\d+)\s+P2=(\d+)\s+P3=(\d+)/i.exec(String(value));
  return m ? { p1: +m[1], p2: +m[2], p3: +m[3] } : null;
}

const sameValue = (a, b) =>
  a !== null && a !== undefined && b !== null && b !== undefined
  && String(a).trim().toLowerCase() === String(b).trim().toLowerCase();

/**
 * Parent-issued binding facts the handback must match (C6: "explicit valid match
 * can promote"). A missing or different Bead/Candidate/Digest/Counts is a binding
 * failure, so a provisional `msg` or a wrong peer's numbers never promote.
 * W1/W2 (AUD-25): Round and Seat live in W2 `msg` / receipt / assignment rather
 * than inside the W1 handback block; if present in the handback or receipt they
 * must match, and Seat falls back to the assigned role when absent from W1.
 * Pure; an absent binding adds nothing.
 */
function bindingProblems(hb, binding, assignedRole = null) {
  if (!binding || typeof binding !== "object") return [];
  const facts = [];
  const add = (fact, wanted, got) => facts.push({
    fact,
    detail: `HANDBACK: ${fact} — the handback does not bind to the assignment (expected ${JSON.stringify(wanted)}, got ${JSON.stringify(got)}).`,
  });
  if (binding.bead !== undefined && !sameValue(binding.bead, hb.field("Bead"))) {
    add("bead-mismatch", binding.bead, hb.field("Bead"));
  }
  if (binding.round !== undefined) {
    const hbRound = hb.field("Round");
    const receiptRound = binding.receiptRound ?? binding.receipt?.round ?? null;
    if (hbRound !== null && !sameValue(binding.round, hbRound)) {
      add("round-mismatch", binding.round, hbRound);
    } else if (receiptRound !== null && !sameValue(binding.round, receiptRound)) {
      add("round-mismatch", binding.round, receiptRound);
    }
  }
  if (binding.seat !== undefined) {
    const hbSeat = hb.field("Seat");
    const receiptSeat = binding.receiptSeat ?? binding.receipt?.seat ?? null;
    const effectiveSeat = hbSeat ?? receiptSeat ?? assignedRole;
    if (effectiveSeat !== null && effectiveSeat !== undefined && !sameValue(binding.seat, effectiveSeat)) {
      add("seat-mismatch", binding.seat, effectiveSeat);
    }
  }
  const wantDigest = binding.digest ?? binding.candidate;
  if (wantDigest !== undefined) {
    const gotDigest = hb.field("Digest") ?? hb.field("Candidate");
    if (!sameValue(wantDigest, gotDigest)) add("digest-mismatch", wantDigest, gotDigest);
  }
  const wantCounts = normCounts(binding.counts);
  if (wantCounts) {
    const got = hb.field("Counts");
    const gotCounts = normCounts(got);
    if (!gotCounts || gotCounts.p1 !== wantCounts.p1 || gotCounts.p2 !== wantCounts.p2 || gotCounts.p3 !== wantCounts.p3) {
      add("counts-mismatch", wantCounts, got);
    }
  }
  return facts;
}

const HB_FIELDS = ["Bead", "Phase-Review", "Round", "Seat", "Candidate", "Digest", "Counts"];

/**
 * The pure SubagentStop validator (CONTRACTS C6):
 * `validateHandback(text, assignedRole, verifiedMode, binding)`.
 *
 * `text` is the exact host-bound final result (the documented
 * `last_assistant_message`), `assignedRole`/`verifiedMode` are the assignment's
 * own values — never a mode guessed from a CC transcript — and `binding` is the
 * optional parent-issued record `{bead, round, seat, candidate, digest, counts}`.
 *
 * @returns {{valid: boolean, problems: string[], facts: Array<{fact: string, detail: string}>,
 *   disposition: string|null, result: string|null, mode: string|null, fields: object}}
 */
export function validateHandback(text, assignedRole, verifiedMode, binding = null) {
  const hb = parseHandback(text);
  const beadRisk = typeof binding?.risk === "string" ? binding.risk.trim().toUpperCase() : "";
  const problems = handbackProblems(assignedRole, hb, verifiedMode, beadRisk);
  const facts = hb ? bindingProblems(hb, binding, assignedRole) : [];
  for (const f of facts) problems.push(f.detail);
  const fields = {};
  if (hb) for (const name of HB_FIELDS) { const v = hb.field(name); if (v !== null) fields[name] = v; }
  return {
    valid: problems.length === 0,
    problems,
    facts,
    disposition: hb?.disposition ?? null,
    result: hb?.result ?? null,
    mode: verifiedMode ?? null,
    fields,
  };
}

/** Lower-cased, trimmed mode label, or null. */
const normalizeMode = (value) =>
  typeof value === "string" && value.trim() ? value.trim().toLowerCase() : null;

/**
 * The `MODE: <x>` label, read from the first lines of the agent transcript with
 * `readTranscript()` — the only transcript read in this core, and never on pi.
 * The plan §P1 seam: a pi host supplies its own reader there, so a session file
 * is read the same way a CC `.jsonl` is.
 */
function readSpawnMode(path, host) {
  const transcript = readTranscript(path, host);
  const lines = Array.isArray(transcript?.lines) ? transcript.lines.slice(0, 5) : [];
  for (const line of lines) {
    if (!line) continue;
    let obj;
    try {
      obj = JSON.parse(line);
    } catch {
      const raw = RAW_MODE_RE.exec(line);
      if (raw) return normalizeMode(raw[1]);
      continue;
    }
    const strings = [];
    const walk = (v) => { if (typeof v === "string") strings.push(v); else if (v && typeof v === "object") Object.values(v).forEach(walk); };
    walk(obj);
    // `MODE: x` label, or the Scout's `## Mode: Exploration|Synthesis` heading (same word, any case).
    for (const t of strings) { const m = /^(?:## )?MODE:\s*(\S+)/im.exec(t); if (m) return normalizeMode(m[1]); }
  }
  return null;
}

/**
 * The verified spawn mode of this assignment.
 *
 * CC: the `MODE:` label of the spawn prompt, read through the transcript.
 * pi: the trusted spawn-mode metadata the adapter passes from its own record of
 * the spawn (the pi API) — `workflow.spawnMode` or a top-level `spawnMode`.
 * pi never reads a transcript here: a pi session file is not authority for what a
 * role was assigned, and there is no `MODE:` label to guess from.
 */
function spawnModeOf(input, identity, host) {
  if (host?.kind !== "pi") return readSpawnMode(input?.agent_transcript_path, host);
  return normalizeMode(identity?.spawnMode ?? identity?.spawn_mode
    ?? input?.spawnMode ?? input?.spawn_mode);
}

/** Role from documented `agent_type` ("oh-my-beads:worker" → "worker"), or the pi identity's role. */
function detectRole(input, identity = null) {
  const name = stripAgentPrefix(input?.agent_type) ?? stripAgentPrefix(identity?.role);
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

function hasTestcasesFile(dir) {
  const plansDir = join(getArtifactsDir(dir), "plans");
  if (!existsSync(plansDir)) return false;
  try {
    return readdirSync(plansDir, { withFileTypes: true }).some(
      (e) => e.isFile() && /^testcases-.+\.md$/.test(e.name)
    );
  } catch { return false; }
}

/**
 * The deliverable warnings of one stop event, in the order the CC shell has always
 * printed them. Shared by both hosts: the checks only read the project and the
 * workflow state dir the host selected.
 */
function deliverableWarnings({ directory, stateDir, role, agentId, featureSlug, lastMessage, spawnMode }) {
  const hb = parseHandback(lastMessage);
  const nonDoneExempt = (role === "scout" || role === "architect") && Boolean(hb && NON_DONE_RESULTS.has(hb.result));
  // B6: a Scout spawned in Exploration Mode returns questions; CONTEXT.md is the Synthesis deliverable.
  // No mode label (or any other mode) keeps the CONTEXT.md checks.
  const exploring = role === "scout" && spawnMode === "exploration";
  // B7 / OPT-02: in planning and lite modes the Architect returns the draft in its message; Master writes plan.md after gate approval.
  const draftPlan = role === "architect" && (spawnMode === "planning" || spawnMode === "planning-revision" || spawnMode === "lite");
  const testcases = role === "architect" && spawnMode === "testcases";

  // 2. Collect missing deliverables from file-based checks
  const warnings = [];
  const expected = exploring || draftPlan || testcases || nonDoneExempt ? null : ROLE_DELIVERABLES[role];

  if (expected?.files) {
    for (const glob of expected.files) {
      const targetGlob = role === "scout" && featureSlug && glob === "history/*/CONTEXT.md"
        ? `history/${featureSlug}/CONTEXT.md`
        : glob;
      const baseDir = getArtifactsDir(directory);
      const parts = targetGlob.split("/");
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
        warnings.push(`Missing expected deliverable: ${targetGlob}`);
      }
    }
  }

  // 3. Detailed deliverable verification
  if (nonDoneExempt) {
    // Non-DONE results (BLOCKED, REOPEN_REQUEST, DEPENDENCY_REQUEST) on scout/architect are exempt from file deliverables.
  } else if (testcases) {
    if (!hasTestcasesFile(directory)) {
      warnings.push("Missing expected deliverable: plans/testcases-*.md");
    }
  } else if (draftPlan && !hasFinalMessage({ lastMessage })) {
    warnings.push("Deliverable check failed: draft plan in the final message (NOT FOUND)");
  } else if (!exploring && !draftPlan) {
    const verification = verifyDeliverables(directory, role, agentId, featureSlug, { lastMessage, stateDir });
    for (const check of verification.checks.filter(c => !c.passed)) {
      warnings.push(`Deliverable check failed: ${check.name} (${check.detail})`);
    }
  }

  return warnings;
}

/** Candidate and Counts of a Reviewer handback are checked against the stored bead record (facts only). */
function recordHandbackFacts(stateDir, role, hb, host) {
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
  const seatRec = rec.seats_returned?.[role];
  if (m && seatRec) {
    const match = seatRec.p1 === +m[1] && seatRec.p2 === +m[2] && seatRec.p3 === +m[3];
    if (!match) issues.push("counts-mismatch");
  }
  if (!issues.length) return;
  updateReview(stateDir, bead, (r) => {
    r.facts = r.facts || [];
    for (const f of issues) r.facts.push({ fact: f, detail: counts || cand || "", at: new Date(host.now()).toISOString() });
  }, host);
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

/** Record round-keyed verifier (MODE: batch) completion into hook-health.json (V3-04). */
function recordBatchVerifier(stateDir, role, mode, hb, host) {
  if (role !== "verifier" || mode !== "batch" || !hb) return;
  const phaseReview = hb.field("Phase-Review") || "";
  const m = /\s+(\d+)\s*$/.exec(phaseReview.trim()) || /^(\d+)\s*$/.exec(phaseReview.trim());
  const k = m ? String(parseInt(m[1], 10)) : "1";
  const cmdsText = hb.block("Commands") || "";
  const commandsOk = hb.result === "APPROVE" ? commandsPassForApprove(cmdsText) : CMD_LINE_RE.test(cmdsText);
  updateHealth(stateDir, (h) => {
    h.batch_verifiers = h.batch_verifiers || {};
    h.batch_verifiers[k] = {
      result: hb.result,
      commands_ok: commandsOk,
      phase_review: phaseReview,
      ts: new Date(host.now()).toISOString(),
    };
  }, host);
}

/** Elapsed duration in ms between an ISO `started_at` and `nowMs`, or null if unavailable. */
function computeDurationMs(startedAt, nowMs) {
  const startMs = typeof startedAt === "string" ? Date.parse(startedAt) : NaN;
  if (!Number.isFinite(startMs) || !Number.isFinite(nowMs)) return null;
  return Math.max(0, nowMs - startMs);
}

// --- CC: write before validation, exactly as the shell has always done -------

async function handleCc(input, host) {
  const directory = input.cwd || host.projectDir;
  const { stateDir } = resolveStateDir(directory, input, host);
  const trackingFile = join(stateDir, "subagent-tracking.json");

  const role = detectRole(input);
  const agentId = input.agent_id ?? `${role}-${host.now()}`;

  // 1. Update subagent tracking state (AUD-09: locked RMW, upsert if SubagentStart missed/raced)
  withLock(join(stateDir, "subagent-tracking.lock"), () => {
    const tracking = readJson(trackingFile) || { agents: [] };
    if (!Array.isArray(tracking.agents)) tracking.agents = [];
    const nowMs = host.now();
    const nowIso = new Date(nowMs).toISOString();
    const agent = tracking.agents.find(a => a.id === agentId);
    if (agent) {
      agent.status = "stopped";
      agent.stopped_at = nowIso;
      const durationMs = computeDurationMs(agent.started_at, nowMs);
      if (durationMs !== null) agent.duration_ms = durationMs;
      if (typeof input.agent_transcript_path === "string") agent.transcript_path = input.agent_transcript_path;
    } else {
      const entry = {
        id: agentId,
        role,
        started_at: nowIso,
        status: "stopped",
        stopped_at: nowIso,
        duration_ms: 0,
      };
      if (typeof input.agent_transcript_path === "string") entry.transcript_path = input.agent_transcript_path;
      tracking.agents.push(entry);
    }
    writeJsonAtomic(trackingFile, tracking, host);
  }, { now: host?.now, tries: 25, waitMs: 15 });

  // Deliverables are only enforced for OMB roles inside an active OMB session.
  const session = readJson(join(stateDir, "session.json"));
  if (!session?.active || role === "unknown") return null;
  const featureSlug = session.feature_slug ?? null;

  // W3.2: process <remember> and <skill-feedback> tags from subagent final assistant prose
  if (typeof input.last_assistant_message === "string" && input.last_assistant_message) {
    processMemoryAndFeedbackTags(input.last_assistant_message, directory, host);
  }

  // One transcript read at most, reused by the deliverable and handback checks.
  let modeRead = false;
  let modeValue = null;
  const spawnMode = () => {
    if (!modeRead) { modeRead = true; modeValue = readSpawnMode(input.agent_transcript_path, host); }
    return modeValue;
  };

  // 2 + 3. Deliverables
  const warnings = deliverableWarnings({
    directory,
    stateDir,
    role,
    agentId,
    featureSlug,
    lastMessage: input.last_assistant_message,
    spawnMode: role === "scout" || role === "architect" ? spawnMode() : null,
  });

  // 3b. Handback block (W1): Mr.Beads sessions only, Peers only.
  // W1.1: Always record facts & batch_verifiers even when stop_hook_active === true (retry pass).
  if (session.mode === "mr.beads" && !HANDBACK_EXEMPT.has(role)) {
    const hb = parseHandback(input.last_assistant_message);
    const mode = hb ? spawnMode() : null;
    const bead = role === "reviewer" ? hb?.field("Bead") : null;
    const revRec = bead ? readReview(stateDir, bead) : null;
    const risk = revRec?.risk || "";
    const hasVerifierSeat = Array.isArray(revRec?.seats) && revRec.seats.includes("verifier");
    const riskBinding = risk && !(risk === "R2" && hasVerifierSeat) ? { risk } : null;
    const hbProblems = validateHandback(input.last_assistant_message, role, mode, riskBinding).problems;
    warnings.push(...hbProblems);
    if (hb) {
      try { recordHandbackFacts(stateDir, role, hb, host); } catch { /* facts are best effort */ }
      if (hbProblems.length === 0 || input.stop_hook_active === true) {
        try { recordBatchVerifier(stateDir, role, mode, hb, host); } catch { /* best effort */ }
      }
      try { warnings.push(...missingSeatVerdict(stateDir, role, hb)); } catch { /* best effort */ }
    }
  }

  // Loop guard: already continuing because of a stop hook → telemetry recorded above, never block again.
  if (input.stop_hook_active === true) return null;

  // 4. Block only when something is missing; print nothing on success.
  if (warnings.length === 0) return null;
  return buildStopBlockOutput(
    `[oh-my-beads] Subagent ${role} (${agentId}) is not done yet:\n` +
    `${warnings.map(w => `  - ${w}`).join("\n")}\n` +
    `Produce the missing deliverables before finishing.`
  );
}

// --- pi: validate first, account after (C6) ---------------------------------

/** Two stop events per assignment: the handback and at most one correction. */
const PI_MAX_ATTEMPTS = 2;

/** Stop reasons that are never retried (CONTRACTS C6: abort, timeout, cancel). */
const NO_RETRY_REASONS = new Set(["abort", "aborted", "cancel", "cancelled", "canceled", "timeout", "timed-out", "timed_out"]);

/** True for a settlement that must not be corrected (abort, timeout, cancel). */
function noRetry(input, identity) {
  if (input?.aborted === true || identity?.aborted === true) return true;
  const reason = [
    input?.stopReason, input?.stop_reason, input?.outcome,
    identity?.stopReason, identity?.stop_reason, identity?.outcome,
  ].find(v => typeof v === "string");
  return reason ? NO_RETRY_REASONS.has(reason.trim().toLowerCase()) : false;
}

/** The assignment generation (CONTRACTS C6 "expected generation binding"); 0 when absent. */
function generationOf(identity) {
  const g = identity?.generation;
  return typeof g === "number" && Number.isFinite(g) ? g : 0;
}

/**
 * The logical assignment this stop event belongs to: assignment (peer id) +
 * child physical session + generation (review P1-1, P1-2). A correction keeps
 * the physical session and the generation, so only the rotating run id an
 * `agent_id` carries may change between the two attempts. `parentId` and the
 * canonical (workflow) `session_id` are shared by sibling children and are never
 * part of the key. `agentId` is used only when the identity names neither an
 * assignment nor a child session.
 */
function assignmentKey(identity, agentId) {
  const assignment = identity?.peerId ?? identity?.assignmentId ?? null;
  const session = identity?.localSessionId ?? identity?.sessionFile ?? null;
  if (assignment === null && session === null) return `run:${agentId}#g${generationOf(identity)}`;
  return `${assignment ?? "-"}|${session ?? "-"}#g${generationOf(identity)}`;
}

/**
 * The tracking row of this stop event. An `agent_id` match wins; a `peer_id` hit
 * counts only when the generation matches too (review P3-1), so one generation
 * never marks another's row.
 *
 * The run id is never part of the match: a pi resume keeps the child session but
 * issues a NEW run id (spike S6 measured 3cab4ad4 → 0b1dc6f7, and the child
 * session file stays), so both the row's `run_id` and the event's `agent_id`
 * change under a correction. Requiring them to agree left the corrected
 * assignment's row `running` for ever while the attempt record said `stopped`
 * (review round 3 P1).
 */
function trackingRow(agents, agentId, identity) {
  const byId = agents.find(a => a.id === agentId);
  if (byId) return byId;
  if (identity?.peerId === undefined || identity?.peerId === null) return null;
  const gen = generationOf(identity);
  return agents.find((a) => {
    const w = a.workflow && typeof a.workflow === "object" ? a.workflow : {};
    if ((a.peer_id ?? w.peer_id) !== identity.peerId) return false;
    const rowGen = a.generation ?? w.generation;
    return (typeof rowGen === "number" ? rowGen : 0) === gen;
  }) ?? null;
}

/**
 * Context of the child, measured through the pi host API (AC 5, CONTRACTS C6):
 * `host.context.usage({sessionFile, localSessionId, runId})` returns the host's
 * own numbers (for example `{tokens, contextWindow, percent}`). The core never
 * estimates context from a transcript. No hook, a throw or a non-object is
 * `{available:false}` with the reason; a stop event is never failed by it.
 */
function measureContext(host, identity) {
  const usage = host?.context?.usage;
  if (typeof usage !== "function") return { available: false, reason: "host has no context API" };
  try {
    const out = usage({
      sessionFile: identity?.sessionFile ?? null,
      localSessionId: identity?.localSessionId ?? null,
      runId: identity?.runId ?? null,
    });
    if (!out || typeof out !== "object") return { available: false, reason: "context API returned no object" };
    return { available: true, ...out };
  } catch (err) {
    return { available: false, reason: `context API failed: ${err?.message ?? err}` };
  }
}

/** The parent-issued assignment facts of a pi stop event, or null. */
function bindingOf(input, identity) {
  const binding = input?.binding ?? identity?.binding ?? null;
  return binding && typeof binding === "object" ? binding : null;
}

async function handlePi(input, host) {
  // An unbound or refused pi caller has no workflow: nothing is recorded and
  // nothing is retried (C1 identity, "ended workflows" in C6).
  const selection = workflowSelection(input, host);
  if (!selection.ok || !selection.stateDir) return null;
  const stateDir = selection.stateDir;

  const identity = workflowIdentityOf(input);
  const role = detectRole(input, identity);
  if (role === "unknown") return null;      // missing identity: never retried
  if (input.stop_hook_active === true) return null; // a continuation is already in flight
  if (noRetry(input, identity)) return null;        // abort/timeout/cancel: never retried

  const session = readJson(join(stateDir, "session.json"));
  if (!session?.active) return null;

  const directory = identity?.projectRoot ?? input.cwd ?? host.projectDir;
  const agentId = input.agent_id ?? identity?.runId ?? `${role}-${host.now()}`;
  const key = assignmentKey(identity, agentId);
  const generation = generationOf(identity);

  const mode = spawnModeOf(input, identity, host);
  const rawBinding = bindingOf(input, identity);
  const hb = parseHandback(input.last_assistant_message);
  let binding = rawBinding;
  if (role === "reviewer" && !binding?.risk) {
    const bead = binding?.bead ?? hb?.field("Bead") ?? null;
    const revRec = bead ? readReview(stateDir, bead) : null;
    const risk = revRec?.risk || "";
    const hasVerifierSeat = Array.isArray(revRec?.seats) && revRec.seats.includes("verifier");
    if (risk && !(risk === "R2" && hasVerifierSeat)) {
      binding = binding ? { ...binding, risk } : { risk };
    }
  }
  const verdict = validateHandback(input.last_assistant_message, role, mode, binding);

  const warnings = deliverableWarnings({
    directory,
    stateDir,
    role,
    agentId,
    featureSlug: session.feature_slug ?? null,
    lastMessage: input.last_assistant_message,
    spawnMode: mode,
  });
  if (session.mode === "mr.beads" && !HANDBACK_EXEMPT.has(role)) warnings.push(...verdict.problems);

  const trackingFile = join(stateDir, "subagent-tracking.json");
  const nowMs = host.now();
  const at = new Date(nowMs).toISOString();
  let attempt = 1;
  let account = "stopped";

  withLeaseSync(stateDir, () => {
    withLock(join(stateDir, "subagent-tracking.lock"), () => {
      const tracking = readJson(trackingFile) || { agents: [] };
      if (!Array.isArray(tracking.agents)) tracking.agents = [];
      const handbacks = tracking.handbacks && typeof tracking.handbacks === "object" && !Array.isArray(tracking.handbacks)
        ? tracking.handbacks
        : {};

      // A stored record of another generation is not a prior attempt (review P1-2).
      const stored = handbacks[key] ?? null;
      const prior = stored && (stored.generation ?? 0) === generation ? stored : null;
      attempt = (prior?.attempts ?? 0) + 1;

      if (prior?.state === "blocked") account = "blocked"; // terminal: never a third run, never acceptance
      else if (warnings.length === 0) account = "stopped";
      else if (attempt < PI_MAX_ATTEMPTS) account = "pending-correction";
      else account = "blocked";

      handbacks[key] = {
        state: account,
        attempts: attempt,
        problems: warnings,
        role,
        mode,
        bead: binding?.bead ?? verdict.fields.Bead ?? null,
        round: binding?.round ?? verdict.fields.Round ?? null,
        generation,
        at,
      };
      tracking.handbacks = handbacks;

      // Accounting: the entry is marked stopped only for a valid result (or its
      // correction); a rejected first handback leaves it pending, never stopped.
      const entry = trackingRow(tracking.agents, agentId, identity);
      if (entry && account === "stopped") {
        entry.status = "stopped";
        entry.stopped_at = at;
        const durationMs = computeDurationMs(entry.started_at, nowMs);
        if (durationMs !== null) entry.duration_ms = durationMs;
      } else if (entry && account === "blocked") {
        entry.status = "blocked";
        entry.blocked_at = at;
        const durationMs = computeDurationMs(entry.started_at, nowMs);
        if (durationMs !== null) entry.duration_ms = durationMs;
      }
      writeJsonAtomic(trackingFile, tracking, host);
    }, { now: host?.now, tries: 25, waitMs: 15 });
    if (session.mode === "mr.beads" && hb && (account === "stopped" || account === "blocked")) {
      try { recordBatchVerifier(stateDir, role, mode, hb, host); } catch { /* best effort */ }
    }
  }, { pid: host?.pid });

  return {
    account,
    warnings,
    handback: {
      valid: verdict.valid,
      problems: verdict.problems,
      binding: verdict.facts,
      attempt,
      blocked: account === "blocked",
      disposition: verdict.disposition,
      result: verdict.result,
      mode,
      assignment: key,
      generation,
    },
    context: measureContext(host, identity),
  };
}

/**
 * SubagentStop for either host.
 *
 * @param {object|null} input — the hook payload (see the CC shell for the fields)
 * @param {object} host — scripts/core/host.mjs host (ccHost() or piHost())
 * @returns {Promise<object|null>} CC: `{decision:"block", reason}`, or `null` to
 *   let the subagent stop (the shell prints nothing). pi: `{account, warnings,
 *   handback, context}` or `null` when nothing is recorded and nothing is corrected.
 */
export async function handle(input, host) {
  if (!input || typeof input !== "object") return null;
  return host?.kind === "pi" ? handlePi(input, host) : handleCc(input, host);
}
