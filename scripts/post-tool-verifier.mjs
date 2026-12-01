#!/usr/bin/env node

/**
 * oh-my-beads post-tool verifier — PostToolUse hook.
 *
 * Runs after every tool call. Responsibilities:
 * 1. Track Worker file modifications (Write/Edit) against reserved scope
 * 2. Detect tool failures (Bash exit codes, compile/test errors)
 * 3. Update session state with progress and failure counters
 * 4. Flag out-of-scope file modifications
 *
 * Safety:
 * - Read-only: never modifies source code
 * - Lightweight: fast JSON checks, no subprocess spawning
 * - Graceful: failures in this hook never block Claude
 */

import { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync } from "fs";
import { join, dirname } from "path";
import { resolveStateDir, getProjectStateRoot } from "./state-tools/resolve-state-dir.mjs";
import { readJson, writeJsonAtomic, hookOutput as _hookOutput, getQuietLevel, beadsVillageCommand, stripAgentPrefix, isRegularFile } from "./helpers.mjs";
import {
  updateReview, readAllReviews, updateHealth, computeCandidate, toRelPath, writeDigest, writeAffectsBead, normSeat, parsePlanSeats,
  applyReserve, applyWrite, applyPlan, applyVerdict, applyAccept, applyChangesRequested, applyBlock,
} from "./review-state.mjs";
import { getSupervisorConfig } from "./config.mjs";
import { startRun, readSupervisor, findRun } from "./supervisor-launch.mjs";
import { loadMemory, saveMemory, addHotPath } from "./project-memory.mjs";
import { unwrapFence } from "./fence.mjs";

// --- Constants ---
const MAX_OUTPUT_CHARS = parseInt(process.env.OMB_MAX_OUTPUT_CHARS || "12000", 10);

const FAILURE_KEYWORDS = [
  /\berror TS\d+\b/i,           // TypeScript errors
  /\bSyntaxError\b/,            // JS/TS syntax errors
  /\bFAIL\b/,                   // Test runner FAIL
  /\bnpm ERR!/,                 // npm errors
  /\bBuild failed\b/i,          // Generic build failure
  /\bCannot find module\b/i,    // Module resolution
  /\bENOENT\b/,                 // File not found
  /\bSegmentation fault\b/i,    // Crash
  /\bexit code [1-9]\b/i,       // Non-zero exit
  /\bcommand failed\b/i,        // Generic command failure
];

const CODE_TOOLS = new Set(["Write", "Edit"]);
const HOT_PATH_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit"]);
const BASH_TOOL = "Bash";
// Memory is now saved on every mutation (dirty flag). writeJsonAtomic is fast (tmp + rename).

// --- Helpers ---
// SLP context (candidate hash, AP warnings) is appended to every output; it is critical, not quiet-able.
let slpContext = null;
const hookOutput = (additionalContext) => {
  _hookOutput("PostToolUse", [additionalContext, slpContext].filter(Boolean).join("\n") || null);
};

// --- Mr.Beads review state (spec W2, W3, W4) ---

/** tool_response of an MCP call as an object, or null (shape unverified, U13). */
function parseResponse(resp) {
  try {
    if (resp && typeof resp === "object") {
      const blocks = Array.isArray(resp) ? resp : resp.content;
      if (Array.isArray(blocks)) {
        const t = blocks.find((c) => c && c.type === "text")?.text;
        if (typeof t === "string") { try { return JSON.parse(t); } catch { return null; } }
      }
      return resp;
    }
    if (typeof resp === "string") return JSON.parse(resp);
  } catch { /* not JSON */ }
  return null;
}

/** Granted paths of a reserve call; falls back to the requested ones, flagged unverified. */
function grantedPaths(resp, requested) {
  const o = parseResponse(resp);
  if (o && typeof o === "object") {
    for (const k of ["granted", "reserved", "acquired", "ok_paths", "paths"]) {
      if (Array.isArray(o[k])) return { paths: o[k].map((x) => (typeof x === "string" ? x : x?.path)).filter(Boolean), unverified: false };
    }
    if (o.error || o.err || o.ok === 0 || o.ok === false) return { paths: [], unverified: false };
  }
  return { paths: requested, unverified: true };
}

const bodyField = (body, key) => {
  const m = new RegExp(`^${key}:[ \\t]*(.*)$`, "m").exec(body || "");
  return m ? m[1].trim() : null;
};

function parseCounts(text) {
  const m = /P1=(\d+)\s+P2=(\d+)\s+P3=(\d+)/.exec(text || "");
  return m ? { p1: +m[1], p2: +m[2], p3: +m[3] } : { p1: 0, p2: 0, p3: 0 };
}

const MUTATING_BV = new Set(["msg", "reserve", "release", "claim", "done", "add", "assign"]);
const POLL_BV = new Set(["ls", "inbox", "reservations"]);

/** Handle one PostToolUse event for a Mr.Beads session. Returns nothing; sets slpContext. */
function handleReviewState(data, S, directory, toolName) {
  const bv = beadsVillageCommand(toolName);
  const input = data.tool_input || {};
  const agentId = data.agent_id || "";
  const agentType = data.agent_type || "";
  const now = new Date().toISOString();

  // AP-6: the same read-only beads call repeated with no mutating call in between.
  if (bv && POLL_BV.has(bv)) {
    const key = bv + JSON.stringify(input);
    updateHealth(S, (h) => {
      h.poll = h.poll && h.poll.key === key ? { key, count: h.poll.count + 1 } : { key, count: 1 };
      if (h.poll.count === 5) {
        h.ap = h.ap || [];
        h.ap.push("AP-6");
        slpContext = `[oh-my-beads] AP-6 polling: the same ${bv} call ran 5 times with no state change. Wait for an event instead of polling.`;
      }
    });
  } else if ((bv && MUTATING_BV.has(bv)) || ["Write", "Edit", "MultiEdit", "Agent"].includes(toolName)) {
    updateHealth(S, (h) => { if (h.poll) h.poll = null; });
  }

  // reserve: record granted paths per bead.
  if (bv === "reserve") {
    const m = /^bead:(\S+)/.exec(String(input.reason ?? ""));
    if (!m) return;
    const requested = (Array.isArray(input.paths) ? input.paths : [input.paths]).filter((p) => typeof p === "string");
    const { paths, unverified } = grantedPaths(data.tool_response, requested);
    updateReview(S, m[1], (rec) => applyReserve(rec, {
      agent_id: agentId, paths: paths.map((p) => (/[*?[\]{}]/.test(p) ? p : toRelPath(directory, p))),
      mode: input.mode, region: input.region, unverified, now,
    }));
    return;
  }

  // Write/Edit/MultiEdit: log per bead, void after freeze.
  if (toolName === "Write" || toolName === "Edit" || toolName === "MultiEdit") {
    const fp = input.file_path;
    if (typeof fp !== "string") return;
    const rel = toRelPath(directory, fp);
    const digests = toolName === "MultiEdit" && Array.isArray(input.edits)
      ? input.edits.map((e) => writeDigest(rel, "Edit", e || {}))
      : [writeDigest(rel, toolName, input)];
    const isWorker = stripAgentPrefix(agentType) === "worker";
    for (const rec of readAllReviews(S)) {
      const kind = writeAffectsBead(rec, agentId, rel);
      if (!kind) continue;
      updateReview(S, rec.bead, (r) => {
        for (const digest of digests) applyWrite(r, { agent_id: agentId, path: rel, digest, kind, now });
        if (isWorker && kind === "agent") {
          // AP-7: a Worker wrote outside its own reservations.
          const own = (r.reservations || []).filter((x) => x.agent_id === agentId).flatMap((x) => x.paths || []);
          const covered = own.some((p) => { const q = String(p).replace(/\/$/, ""); return rel === q || rel.startsWith(q + "/"); });
          if (!covered) {
            r.ap = r.ap || [];
            r.ap.push("AP-7");
            r.facts = r.facts || [];
            r.facts.push({ fact: "out-of-scope-write", detail: rel, at: now });
          }
        }
      });
    }
    return;
  }

  if (bv !== "msg") return;
  updateHealth(S, (h) => { h.msg_seen = (h.msg_seen || 0) + 1; });
  const subj = String(input.subj ?? "");
  const body = String(input.body ?? "");
  const lm = /^\[([A-Z][A-Z_-]*)\]\s+(\S+)(?:\s+(\S+))?/.exec(subj);
  if (!lm) return;
  const [, label, id, second] = lm;

  // BUG-4: remember when Master sent [ROUND-REVIEW] and [ROUND-CLOSE] for round <k>, in order (seq),
  // so state-bridge `write --phase complete` can warn when 6.5 was skipped or came after the close.
  if ((label === "ROUND-REVIEW" || label === "ROUND-CLOSE") && !agentId) {
    const k = String(second || "1");
    updateHealth(S, (h) => {
      h.seq = (h.seq || 0) + 1;
      h.rounds = h.rounds || {};
      const r = (h.rounds[k] = h.rounds[k] || {});
      if (label === "ROUND-REVIEW") r.review = { seq: h.seq, seats: bodyField(body, "Seats") || "", reason: bodyField(body, "Reason") || "", at: now };
      else r.close = { seq: h.seq, at: now };
    });
  }

  if (label === "ROUND-CLOSE") {
    if (agentId) return;
    const cfg = getSupervisorConfig();
    if (!cfg.at.includes("round")) return;
    const key = `round-${second || "1"}`;
    if (findRun(readSupervisor(S), key)) return;
    startRun({ cwd: directory, S, trigger: key, transcript: data.transcript_path, cfg });
    return;
  }

  const round = parseInt(bodyField(body, "Round") ?? "", 10);
  switch (label) {
    case "REVIEW-PLAN": {
      if (agentId) {
        updateReview(S, id, (rec) => { rec.ignored.push({ event: "PLAN", reason: "REVIEW-PLAN from a Peer", at: now }); });
        return;
      }
      const { seats, dropped } = parsePlanSeats(bodyField(body, "Seats"));
      const downgrade = bodyField(body, "Downgrade-Reason");
      if (!seats) {
        updateReview(S, id, (rec) => { rec.ignored.push({ event: "PLAN", reason: `unknown seats: ${dropped.join(" ")}`, at: now }); });
        slpContext = `REVIEW-PLAN ignored for ${id}: unknown seats "${dropped.join(" ")}". Use none or a list of reviewer, verifier, code-reviewer, security-reviewer, then send it again.`;
        return;
      }
      const res = updateReview(S, id, (rec) => {
        const cand = computeCandidate(directory, rec);
        const ok = applyPlan(rec, {
          round, bead_risk: bodyField(body, "Bead-Risk"), risk: bodyField(body, "Risk"),
          downgrade_reason: downgrade === "none" ? "" : downgrade, seats, reason: bodyField(body, "Reason"),
          candidate: cand.candidate, manifest: cand.manifest, facts: cand.facts, now,
        });
        return ok ? { round: rec.round, candidate: rec.candidate } : { rejected: rec.ignored[rec.ignored.length - 1]?.reason };
      });
      if (res.ok && res.value?.rejected) {
        slpContext = `REVIEW-PLAN ignored for ${id}: ${res.value.rejected}. Send it again with a valid Round.`;
      } else if (res.ok && res.value) {
        slpContext = `Candidate frozen: ${id} round ${res.value.round} ${res.value.candidate}` +
          (dropped.length ? `\nREVIEW-PLAN warning: unknown seats dropped: ${dropped.join(" ")}` : "");
      }
      return;
    }
    case "APPROVE":
    case "FINDINGS": {
      const counts = parseCounts(bodyField(body, "Counts"));
      updateReview(S, id, (rec) => applyVerdict(rec, {
        agent_id: agentId, agent_type: agentType, seat: bodyField(body, "Seat"), round,
        candidate: bodyField(body, "Candidate"), verdict: label, ...counts, now,
      }));
      return;
    }
    case "ACCEPT":
      updateReview(S, id, (rec) => applyAccept(rec, { agent_id: agentId, round, candidate: bodyField(body, "Candidate"), now }));
      return;
    case "CHANGES_REQUESTED":
      updateReview(S, id, (rec) => applyChangesRequested(rec, { agent_id: agentId, round, now }));
      return;
    case "BLOCKED":
      if (!agentId) updateReview(S, id, (rec) => applyBlock(rec, { agent_id: agentId, now }));
      return;
    default:
  }
}

const writeJson = (path, data) => writeJsonAtomic(path, data);

function scanKeywords(output) {
  if (!output || typeof output !== "string") return null;
  for (const pattern of FAILURE_KEYWORDS) {
    const match = output.match(pattern);
    if (match) return match[0];
  }
  return null;
}

const EXIT_FIELDS = ["exit_code", "exitCode", "returncode", "returnCode"];

/**
 * Did the call itself say it errored? Looks only at the structured response (and the hook input),
 * never at the words in stdout: `ls` of a log that mentions ENOENT succeeded.
 * Returns a short label ("is_error", "interrupted", "exit code 2") or null.
 */
function errorFlag(resp, data) {
  if (data?.is_error === true || data?.isError === true) return "is_error";
  if (resp && typeof resp === "object" && !Array.isArray(resp)) {
    if (resp.is_error === true || resp.isError === true) return "is_error";
    if (resp.interrupted === true) return "interrupted";
    for (const k of EXIT_FIELDS) {
      const n = resp[k];
      if (typeof n === "number" && Number.isFinite(n) && n !== 0) return `exit code ${n}`;
    }
  }
  return null;
}

/**
 * B2: a Bash call counts as failed when its response says so (is_error, interrupted, non-zero exit
 * field). Output text is scanned for failure keywords only for such a response, to name the cause.
 * A bare string tool_response is Claude Code's form for an errored call (a successful Bash call is an
 * object {stdout, stderr, interrupted, ...}), so a string is scanned as before.
 */
function detectFailure(resp, data, text) {
  const flag = errorFlag(resp, data);
  if (typeof resp === "string") return scanKeywords(text) ?? flag;
  return flag ? (scanKeywords(text) ?? flag) : null;
}

/**
 * Flatten PostToolUse `tool_response` to text. It is a string for failed calls and
 * most MCP tools, but an object for built-ins (Bash: {stdout, stderr, interrupted, ...}).
 */
function stringifyResponse(resp) {
  if (resp == null) return "";
  if (typeof resp === "string") return resp;
  try {
    if (typeof resp.stdout === "string" || typeof resp.stderr === "string") {
      return [resp.stdout, resp.stderr].filter((x) => typeof x === "string" && x).join("\n");
    }
    return JSON.stringify(resp) ?? "";
  } catch { return ""; }
}

function extractFilePath(data) {
  // Write/Edit tools pass file_path
  return data.tool_input?.file_path ?? null;
}

// --- Main ---
let input = "";
process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk) => (input += chunk));
process.stdin.on("end", async () => {
  let data;
  try {
    data = JSON.parse(input.trim());
  } catch {
    hookOutput(null);
    return;
  }

  const directory = data.cwd || process.cwd();
  const { stateDir } = resolveStateDir(directory, data);
  const sessionFile = join(stateDir, "session.json");
  const trackingFile = join(stateDir, "tool-tracking.json");

  // Only active sessions need monitoring
  const session = readJson(sessionFile);
  if (!session || !session.active) {
    hookOutput(null);
    return;
  }

  const toolName = data.tool_name ?? "";
  const toolOutput = stringifyResponse(data.tool_response);
  let toolResult = toolOutput;

  // Clip oversized output to reduce analysis surface
  let clipped = false;
  if (toolResult.length > MAX_OUTPUT_CHARS) {
    toolResult = toolResult.substring(0, MAX_OUTPUT_CHARS) + "\n[TRUNCATED — output exceeded " + MAX_OUTPUT_CHARS + " chars]";
    clipped = true;
  }

  // Load or create tracking state
  let tracking = readJson(trackingFile) || {
    files_modified: [],
    failures: [],
    last_tool: null,
    tool_count: 0,
  };

  tracking.tool_count = (tracking.tool_count || 0) + 1;
  tracking.last_tool = toolName;
  tracking.last_tool_at = new Date().toISOString();

  // Track file modifications from Write/Edit tools
  if (CODE_TOOLS.has(toolName)) {
    const filePath = extractFilePath(data);
    if (filePath && !tracking.files_modified.includes(filePath)) {
      tracking.files_modified.push(filePath);
    }
  }

  // Mr.Beads review state (hook-owned files under the session dir); never blocks the tool.
  if (session.mode === "mr.beads") {
    try { handleReviewState(data, stateDir, directory, toolName); } catch { /* best effort */ }
  }

  // Detect failures in Bash output
  let failureDetected = null;
  if (toolName === BASH_TOOL) {
    failureDetected = detectFailure(data.tool_response, data, toolResult);
    if (failureDetected) {
      const failure = {
        tool: toolName,
        error: failureDetected,
        timestamp: new Date().toISOString(),
        snippet: toolResult.substring(0, 500),
      };
      tracking.failures = tracking.failures || [];
      tracking.failures.push(failure);

      // Update session failure counter
      session.failure_count = (session.failure_count || 0) + 1;
      session.last_failure = failure;
      session.last_checked_at = new Date().toISOString();

      try {
        mkdirSync(stateDir, { recursive: true });
        writeJsonAtomic(sessionFile, session);
      } catch { /* best effort */ }
    }
  }

  // Persist tracking state
  try {
    mkdirSync(stateDir, { recursive: true });
    writeJsonAtomic(trackingFile, tracking);
  } catch { /* best effort */ }

  // --- Project Memory: hot path tracking + command learning ---
  // Throttled: only save to disk every MEMORY_SAVE_INTERVAL tool calls
  try {
    const projectStateRoot = getProjectStateRoot(directory);
    let memory = loadMemory(projectStateRoot);
    let memoryDirty = false;

    // Track hot paths for file-access tools (Read/Edit/Write/MultiEdit)
    if (HOT_PATH_TOOLS.has(toolName)) {
      const filePath = extractFilePath(data);
      if (filePath) {
        addHotPath(memory, filePath, "file");
        memoryDirty = true;
      }
    }

    // Track hot paths from Bash tool commands (extract file paths from command string)
    if (toolName === BASH_TOOL) {
      const bashCmd = unwrapFence(data.tool_input?.command ?? ""); // lane F: PostToolUse sees the fence form
      if (bashCmd) {
        // Match file paths with common code extensions (avoid node_modules, /tmp, etc.)
        const filePathPattern = /(?:^|\s)((?:\.\/|\.\.\/|\/)?(?:[\w./-]+\/)*[\w.-]+\.(?:ts|js|mjs|cjs|py|go|rs|md|json|yaml|yml|tsx|jsx|css|scss|html|vue|svelte|rb|java|kt|swift|c|cpp|h|hpp))\b/g;
        let match;
        while ((match = filePathPattern.exec(bashCmd)) !== null) {
          const fp = match[1];
          // Skip non-project paths
          if (fp.includes("node_modules") || fp.startsWith("/tmp") || fp.startsWith("/dev/") || fp.startsWith("/proc/") || fp.startsWith("/sys/")) continue;
          addHotPath(memory, fp, "bash-access");
          memoryDirty = true;
        }
      }
    }

    // Learn build/test commands from Bash output
    if (toolName === BASH_TOOL && toolResult) {
      const bashInput = unwrapFence(data.tool_input?.command ?? "");
      if (!memory.build) memory.build = { test: "", build: "", lint: "", dev: "", scripts: {} };
      // Detect common build/test command patterns running successfully (no failure detected)
      if (bashInput && !failureDetected) {
        const cmdLearners = [
          { pattern: /\b(?:npm\s+test|yarn\s+test|pnpm\s+test|jest|vitest|pytest|cargo\s+test|go\s+test|mocha)\b/i, field: "test" },
          { pattern: /\b(?:npm\s+run\s+build|yarn\s+build|pnpm\s+build|cargo\s+build|go\s+build|tsc)\b/i, field: "build" },
          { pattern: /\b(?:npm\s+run\s+lint|yarn\s+lint|pnpm\s+lint|eslint|cargo\s+clippy|golangci-lint)\b/i, field: "lint" },
        ];
        for (const { pattern, field } of cmdLearners) {
          if (pattern.test(bashInput) && !memory.build[field]) {
            memory.build[field] = bashInput.trim();
            memoryDirty = true;
          }
        }
      }
    }

    // Save memory on every mutation — writeJsonAtomic is fast (tmp + rename)
    if (memoryDirty) {
      saveMemory(projectStateRoot, memory);
    }
  } catch { /* best effort — don't block tool use */ }

  // --- <remember> tag processing ---
  // When tool output contains <remember priority>content</remember>,
  // append (with dedup) to .oh-my-beads/priority-context.md.
  // When output contains <remember>content</remember>,
  // append to .oh-my-beads/history/working-memory.md with timestamp.
  try {
    const rawOutput = toolOutput;
    // Match <remember priority>...</remember> (priority context — append with dedup)
    const priorityMatch = rawOutput.match(/<remember\s+priority>([\s\S]*?)<\/remember>/);
    if (priorityMatch) {
      const newContent = priorityMatch[1].trim();
      if (newContent.length > 0) {
        const artifactsDir = join(directory, ".oh-my-beads");
        mkdirSync(artifactsDir, { recursive: true });
        const pcPath = join(artifactsDir, "priority-context.md");
        const existing = isRegularFile(pcPath) ? readFileSync(pcPath, "utf8").trim() : "";
        // Parse existing entries (format: [YYYY-MM-DDTHH:MM] content)
        const existingEntries = existing
          ? existing.split("\n").filter(l => l.trim())
          : [];
        // Deduplicate: check if newContent already exists in any entry
        const isDuplicate = existingEntries.some(entry => {
          // Strip timestamp prefix to compare content
          const contentPart = entry.replace(/^\[[^\]]*\]\s*/, "");
          return contentPart === newContent;
        });
        if (!isDuplicate) {
          const now = new Date();
          const ts = now.toISOString().substring(0, 16); // YYYY-MM-DDTHH:MM
          const newEntry = `[${ts}] ${newContent}`;
          let entries = [...existingEntries, newEntry];
          // Enforce 500 char total budget: remove oldest entries until under budget
          while (entries.join("\n").length > 500 && entries.length > 1) {
            entries.shift(); // Remove oldest entry
          }
          // If a single entry exceeds 500 chars, truncate it
          let final = entries.join("\n");
          if (final.length > 500) {
            final = final.substring(0, 500);
          }
          writeFileSync(pcPath, final);
        }
      }
    }
    // Match <remember>...</remember> (working memory — appends)
    const workingMatches = rawOutput.matchAll(/<remember>(?![\s]*priority)([\s\S]*?)<\/remember>/g);
    for (const match of workingMatches) {
      const content = match[1].trim();
      if (content.length > 0) {
        const historyDir = join(directory, ".oh-my-beads", "history");
        mkdirSync(historyDir, { recursive: true });
        const wmPath = join(historyDir, "working-memory.md");
        const timestamp = new Date().toISOString();
        const entry = `\n---\n**${timestamp}**\n${content}\n`;
        // Append to file (create if it doesn't exist)
        try {
          const existing = isRegularFile(wmPath) ? readFileSync(wmPath, "utf8") : "";
          writeFileSync(wmPath, existing + entry);
        } catch { /* best effort */ }
      }
    }
  } catch { /* best effort — don't block tool use */ }

  // --- <skill-feedback> tag processing ---
  // When tool output contains <skill-feedback name="slug" useful="false">reason</skill-feedback>,
  // record negative feedback in skill-feedback.json to suppress unhelpful skills.
  try {
    const rawForFeedback = toolOutput;
    const feedbackMatches = rawForFeedback.matchAll(/<skill-feedback\s+name="([^"]+)"\s+useful="false">([\s\S]*?)<\/skill-feedback>/g);
    for (const match of feedbackMatches) {
      const slug = match[1].trim();
      const reason = match[2].trim();
      if (slug.length > 0) {
        const projectStateRoot = getProjectStateRoot(directory);
        const feedbackPath = join(projectStateRoot, "skill-feedback.json");
        let feedback = readJson(feedbackPath) || {};
        if (!feedback[slug]) {
          feedback[slug] = { negativeCount: 0, lastNegative: null, reason: "" };
        }
        feedback[slug].negativeCount = (feedback[slug].negativeCount || 0) + 1;
        feedback[slug].lastNegative = new Date().toISOString();
        feedback[slug].reason = reason || feedback[slug].reason;
        writeJsonAtomic(feedbackPath, feedback);
      }
    }
  } catch { /* best effort — don't block tool use */ }
  // Failure messages are warnings — suppressed at quiet level 2
  const quiet = getQuietLevel();
  if (failureDetected) {
    if (quiet < 2) {
      hookOutput(
        `[oh-my-beads] Tool failure detected: ${failureDetected}\n` +
        `Phase: ${session.current_phase || session.phase || "unknown"}\n` +
        `Total failures this session: ${session.failure_count}\n` +
        `Review the error and fix before proceeding.`
      );
    } else {
      hookOutput(null);
    }
    return;
  }

  // No issues — pass through (with clipping annotation if needed)
  // Clipping messages are informational — suppressed at quiet level 1+
  if (clipped) {
    if (quiet < 1) {
      hookOutput(`[oh-my-beads] Output clipped from ${(toolOutput).length} to ${MAX_OUTPUT_CHARS} chars.`);
    } else {
      hookOutput(null);
    }
    return;
  }
  hookOutput(null);
});
