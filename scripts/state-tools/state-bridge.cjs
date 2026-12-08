#!/usr/bin/env node

/**
 * oh-my-beads state bridge — CLI interface for state operations.
 *
 * Hybrid state model:
 *   Runtime state → ~/.oh-my-beads/projects/{hash}/
 *   Legacy fallback → {cwd}/.oh-my-beads/state/ (read-only migration)
 *
 * Usage:
 *   node state-bridge.cjs read [--session-id ID] [--cwd DIR]
 *   node state-bridge.cjs write --phase PHASE [--active true|false] [--session-id ID] [--cwd DIR] [--data JSON]
 *   node state-bridge.cjs list [--cwd DIR]
 *   node state-bridge.cjs clear [--session-id ID] [--cwd DIR]
 *   node state-bridge.cjs status [--session-id ID] [--cwd DIR]
 *
 * All output is JSON to stdout.
 */

"use strict";

const { readFileSync, writeFileSync, existsSync, mkdirSync, renameSync, readdirSync, rmSync } = require("fs");
const { join, dirname, resolve } = require("path");
const { createHash } = require("crypto");
const { homedir } = require("os");
const { readJson, writeJsonAtomic } = require("../helpers.cjs");

// --- Inline path helpers (CJS cannot import ESM resolve-state-dir.mjs) ---

function getSystemRoot() {
  return process.env.OMB_HOME || join(homedir(), ".oh-my-beads");
}

function pHash(cwd) {
  return createHash("sha256").update(cwd).digest("hex").slice(0, 8);
}

function getProjectStateRoot(cwd) {
  return join(getSystemRoot(), "projects", pHash(cwd));
}

function getLegacyBaseDir(cwd) {
  return join(cwd, ".oh-my-beads", "state");
}

// readJson and writeJsonAtomic imported from helpers.cjs

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    if (argv[i].startsWith("--")) {
      const key = argv[i].slice(2);
      const val = (i + 1 < argv.length && !argv[i + 1].startsWith("--")) ? argv[++i] : "true";
      args[key] = val;
    } else {
      args._.push(argv[i]);
    }
  }
  return args;
}

function getProjectRoot(args, sessionId) {
  if (args && typeof args.cwd === "string" && args.cwd.trim()) {
    return resolve(args.cwd.trim());
  }
  const cwd = process.cwd();
  if (sessionId && sessionId !== "legacy" && sessionId !== "root") {
    if (!existsSync(join(getProjectStateRoot(cwd), "sessions", sessionId, "session.json"))) {
      const home = homedir();
      let dir = dirname(cwd);
      for (let hops = 0; hops < 8; hops++) {
        if (!dir || dir === home) break;
        if (existsSync(join(getProjectStateRoot(dir), "sessions", sessionId, "session.json"))) {
          return dir;
        }
        const parent = dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
    }
  }
  return cwd;
}

function getSessionDir(projectRoot, sessionId) {
  if (sessionId && sessionId !== "legacy" && sessionId !== "root") {
    return join(projectRoot, "sessions", sessionId);
  }
  return projectRoot;
}

/**
 * Resolve a file: check system-level first, then legacy fallback.
 */
function resolvePath(cwd, projectRoot, sessionId, filename) {
  // System-level session-scoped
  if (sessionId && sessionId !== "legacy" && sessionId !== "root") {
    const sessionPath = join(projectRoot, "sessions", sessionId, filename);
    if (existsSync(sessionPath)) return sessionPath;
  }
  // System-level root
  const systemPath = join(projectRoot, filename);
  if (existsSync(systemPath)) return systemPath;

  // Legacy fallback
  const legacyBase = getLegacyBaseDir(cwd);
  if (sessionId && sessionId !== "legacy" && sessionId !== "root") {
    const legacySessionPath = join(legacyBase, "sessions", sessionId, filename);
    if (existsSync(legacySessionPath)) return legacySessionPath;
  }
  const legacyPath = join(legacyBase, filename);
  if (existsSync(legacyPath)) return legacyPath;

  // Default: system-level
  if (sessionId && sessionId !== "legacy" && sessionId !== "root") {
    return join(projectRoot, "sessions", sessionId, filename);
  }
  return join(projectRoot, filename);
}

// --- Commands ---

function cmdRead(args) {
  const sessionId = args["session-id"] || process.env.CLAUDE_SESSION_ID || null;
  const cwd = getProjectRoot(args, sessionId);
  const projectRoot = getProjectStateRoot(cwd);
  const path = resolvePath(cwd, projectRoot, sessionId, "session.json");
  const data = readJson(path);
  process.stdout.write(JSON.stringify({
    success: true,
    session_id: sessionId || "root",
    path,
    data: data || null,
  }));
}

function cmdWrite(args) {
  const sessionId = args["session-id"] || process.env.CLAUDE_SESSION_ID || null;
  const cwd = getProjectRoot(args, sessionId);
  const projectRoot = getProjectStateRoot(cwd);
  const sessionDir = getSessionDir(projectRoot, sessionId);
  const path = join(sessionDir, "session.json");

  // Read existing or start fresh
  let existing = readJson(path);
  if (!existing) {
    // Try legacy
    existing = readJson(resolvePath(cwd, projectRoot, sessionId, "session.json")) || {};
  }

  // F4: the keys a --data merge dropped (PR-07), so the caller sees that `active`/`mode` were not set.
  const ignored = [];
  // Merge provided fields
  if (args.phase) {
    existing.current_phase = args.phase;
    // AUD-02: advancing past bootstrap clears awaiting_confirmation so persistent-mode
    // enforces stop-blocking during active phases (unless --data explicitly sets it true).
    if (args.phase !== "bootstrap" && args.phase !== "fast_bootstrap") {
      existing.awaiting_confirmation = false;
    }
  }
  if (args.active !== undefined) existing.active = args.active === "true";
  if (args.feature) existing.feature_slug = args.feature;
  if (args.data) {
    try {
      const extra = JSON.parse(args.data);
      // PR-07: `mode` and `active` decide whether the gates run; set them through the
      // dedicated hooks or `--active`, not by a free-form --data merge (unless --allow-mode).
      if (!args["allow-mode"]) {
        for (const k of ["mode", "active"]) if (extra && typeof extra === "object" && k in extra) { ignored.push(k); delete extra[k]; }
      }
      Object.assign(existing, extra);
    } catch { /* ignore bad JSON */ }
  }

  existing.last_checked_at = new Date().toISOString();
  if (!existing.started_at) existing.started_at = new Date().toISOString();

  writeJsonAtomic(path, existing);

  // AUD-01: When deactivating a session-scoped session, mirror-deactivate any
  // matching active project-root session.json so stale root files can never
  // cause ghost [MODE CONFLICT]s.
  if (args.active === "false" && sessionDir !== projectRoot) {
    const rootSessionPath = join(projectRoot, "session.json");
    const rootExisting = readJson(rootSessionPath);
    if (rootExisting && rootExisting.active && (!existing.mode || !rootExisting.mode || rootExisting.mode === existing.mode)) {
      rootExisting.active = false;
      if (args.phase) rootExisting.current_phase = args.phase;
      rootExisting.last_checked_at = existing.last_checked_at;
      writeJsonAtomic(rootSessionPath, rootExisting);
    }
  }

  const out = {
    success: true,
    session_id: sessionId || "root",
    path,
    data: existing,
  };
  if (ignored.length) out.ignored = ignored;
  // BUG-4: warn (never refuse) when a Mr.Beads session is set to complete without Phase 6.5.
  if (args.phase === "complete" && existing.mode === "mr.beads") {
    // No hook-health.json: the hooks never saw this session id (BUG-4: a --session-id that differs from the hook's), so nothing can be checked.
    const warning = existsSync(join(sessionDir, "hook-health.json"))
      ? roundReviewWarning(sessionDir)
      : `no hook record for session ${sessionId || "root"}: Phase 6.5 and the batch verifier could not be checked. ` +
        "Pass the --session-id the hooks use (OMB-STATE: session_id=...).";
    if (warning) out.warning = warning;
  }
  process.stdout.write(JSON.stringify(out));
}

/**
 * Did Master send [ROUND-REVIEW] for the current round, and before its [ROUND-CLOSE]?
 * Facts come from hook-health.json (`rounds`, written by post-tool-verifier) and reviews/*.json.
 * shortcut: current round = highest round number the hooks saw; a round with no message at all is
 * invisible. Upgrade when session.json stores the phase counter.
 * @returns {string|null} a warning text, or null when all is in order.
 */
function roundReviewWarning(sessionDir) {
  const rounds = (readJson(join(sessionDir, "hook-health.json")) || {}).rounds || {};
  const ks = Object.keys(rounds).map(Number).filter(Number.isFinite);
  const k = ks.length ? Math.max(...ks) : null;
  const cur = k === null ? null : rounds[String(k)];
  const label = k === null ? "this session" : `round ${k}`;
  if (cur && cur.review) {
    if (cur.close && cur.close.seq < cur.review.seq) {
      return `[ROUND-CLOSE] for ${label} was sent before its [ROUND-REVIEW]. Phase 6.5 and the batch verifier should run before the close.`;
    }
    return null;
  }
  // No [ROUND-REVIEW]: fine only when every bead was an R0 skip with a recorded reason.
  const dir = join(sessionDir, "reviews");
  let recs = [];
  try {
    recs = readdirSync(dir).filter((f) => f.endsWith(".json")).map((f) => readJson(join(dir, f))).filter((r) => r && r.bead);
  } catch { /* no reviews dir */ }
  const r0Skip = (r) => (r.bead_risk === "R0" || r.risk === "R0") && (r.seats || []).length === 0 && String(r.plan_reason || "").trim() !== "";
  if (recs.every(r0Skip)) return null;
  return `No [ROUND-REVIEW] was recorded for ${label}, and not every bead is an R0 skip with a reason. ` +
    "Run Phase 6.5 (and the batch verifier), send [ROUND-REVIEW] <slug> <k>, then set the phase complete.";
}

function cmdList(args) {
  const cwd = getProjectRoot(args);
  const projectRoot = getProjectStateRoot(cwd);
  const sessions = [];

  // Scan system-level sessions/
  const sessionsDir = join(projectRoot, "sessions");
  if (existsSync(sessionsDir)) {
    try {
      const entries = readdirSync(sessionsDir, { withFileTypes: true });
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        const sessionFile = join(sessionsDir, entry.name, "session.json");
        const data = readJson(sessionFile);
        if (data) {
          sessions.push({
            session_id: entry.name,
            active: data.active || false,
            current_phase: data.current_phase || "unknown",
            started_at: data.started_at || null,
          });
        }
      }
    } catch { /* ignore */ }
  }

  // Check system-level root
  const rootFile = join(projectRoot, "session.json");
  const rootData = readJson(rootFile);
  if (rootData) {
    sessions.push({
      session_id: "root",
      active: rootData.active || false,
      current_phase: rootData.current_phase || "unknown",
      started_at: rootData.started_at || null,
    });
  }

  // Check legacy
  const legacyFile = join(getLegacyBaseDir(cwd), "session.json");
  const legacyData = readJson(legacyFile);
  if (legacyData && !sessions.some(s => s.active)) {
    sessions.push({
      session_id: "legacy",
      active: legacyData.active || false,
      current_phase: legacyData.current_phase || legacyData.phase || "unknown",
      started_at: legacyData.started_at || legacyData.startedAt || null,
    });
  }

  process.stdout.write(JSON.stringify({
    success: true,
    sessions,
    active_count: sessions.filter(s => s.active).length,
  }));
}

function cmdClear(args) {
  const sessionId = args["session-id"] || process.env.CLAUDE_SESSION_ID || null;
  const cwd = getProjectRoot(args, sessionId);
  const projectRoot = getProjectStateRoot(cwd);
  const files = ["session.json", "tool-tracking.json", "subagent-tracking.json", "checkpoint.json"];
  const cleared = [];

  // Clear system-level
  if (sessionId && sessionId !== "legacy" && sessionId !== "root") {
    const sessionDir = join(projectRoot, "sessions", sessionId);
    for (const f of files) {
      const p = join(sessionDir, f);
      if (existsSync(p)) { rmSync(p, { force: true }); cleared.push(p); }
    }
    try {
      if (existsSync(sessionDir) && readdirSync(sessionDir).length === 0) {
        rmSync(sessionDir, { recursive: true, force: true });
      }
    } catch { /* ignore */ }
  }

  // Clear system-level root
  for (const f of files) {
    const p = join(projectRoot, f);
    if (existsSync(p)) { rmSync(p, { force: true }); cleared.push(p); }
  }

  process.stdout.write(JSON.stringify({
    success: true,
    session_id: sessionId || "root",
    cleared,
  }));
}

function readSessionReviews(stateDir) {
  const dir = join(stateDir, "reviews");
  try {
    return readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => readJson(join(dir, f)))
      .filter((r) => r && r.bead);
  } catch {
    return [];
  }
}

function computeStatusMetrics(session, subagents, reviews, supervisor) {
  const agents = Array.isArray(subagents?.agents) ? subagents.agents : [];
  const spawns_by_role = {};
  const spawns_by_model = {};
  for (const agent of agents) {
    if (!agent || typeof agent !== "object") continue;
    const role = typeof agent.role === "string" && agent.role.trim() ? agent.role.trim() : "unknown";
    const model = typeof agent.model === "string" && agent.model.trim() ? agent.model.trim() : "unknown";
    spawns_by_role[role] = (spawns_by_role[role] || 0) + 1;
    spawns_by_model[model] = (spawns_by_model[model] || 0) + 1;
  }

  let wall_clock_ms = null;
  const startMs = typeof session?.started_at === "string" ? Date.parse(session.started_at) : NaN;
  if (Number.isFinite(startMs)) {
    let endMs = Date.now();
    if (session?.active === false) {
      const endCandidate = session.ended_at || session.completed_at || session.last_checked_at;
      const parsedEnd = typeof endCandidate === "string" ? Date.parse(endCandidate) : NaN;
      if (Number.isFinite(parsedEnd)) endMs = parsedEnd;
    }
    wall_clock_ms = Math.max(0, endMs - startMs);
  }

  const per_bead_retries = {};
  let round1Accepts = 0;
  for (const rec of reviews) {
    if (!rec || typeof rec !== "object" || !rec.bead) continue;
    const effectiveRound = Number.isInteger(rec.decision_round) && rec.decision_round > 0
      ? rec.decision_round
      : (Number.isInteger(rec.round) && rec.round > 0 ? rec.round : 1);
    per_bead_retries[rec.bead] = Math.max(0, effectiveRound - 1);
    const accepted = rec.decision === "ACCEPT" || rec.status === "accepted";
    if (accepted && effectiveRound === 1) round1Accepts += 1;
  }
  const beadCount = Object.keys(per_bead_retries).length;
  const first_pass_accept_rate = beadCount > 0 ? Number((round1Accepts / beadCount).toFixed(2)) : null;

  const supervisor_engines = { deterministic: 0, llm: 0 };
  const runs = Array.isArray(supervisor?.runs) ? supervisor.runs : [];
  for (const run of runs) {
    if (!run || typeof run !== "object") continue;
    if (run.engine === "deterministic") supervisor_engines.deterministic += 1;
    else if (run.engine === "llm" || (!run.engine && run.status !== "FAILED")) supervisor_engines.llm += 1;
    else if (typeof run.engine === "string" && run.engine.trim()) {
      supervisor_engines[run.engine] = (supervisor_engines[run.engine] || 0) + 1;
    }
  }

  return {
    spawns_by_role,
    spawns_by_model,
    wall_clock_ms,
    per_bead_retries,
    first_pass_accept_rate,
    supervisor_engines,
  };
}

async function cmdStatus(args) {
  const sessionId = args["session-id"] || process.env.CLAUDE_SESSION_ID || null;
  const cwd = getProjectRoot(args, sessionId);
  const projectRoot = getProjectStateRoot(cwd);

  const sessionPath = resolvePath(cwd, projectRoot, sessionId, "session.json");
  const session = readJson(sessionPath);
  const activeDir = session ? dirname(sessionPath) : getSessionDir(projectRoot, sessionId);
  const tracking = readJson(resolvePath(cwd, projectRoot, sessionId, "tool-tracking.json"));
  const subagents = readJson(resolvePath(cwd, projectRoot, sessionId, "subagent-tracking.json"));
  const supervisor = readJson(join(activeDir, "supervisor.json"))
    || (session ? null : readJson(resolvePath(cwd, projectRoot, sessionId, "supervisor.json")));
  const reviews = readSessionReviews(activeDir);
  const metrics = computeStatusMetrics(session, subagents, reviews, supervisor);

  let telemetry = null;
  try {
    const { pathToFileURL } = require("url");
    const harvestMod = await import(pathToFileURL(join(__dirname, "..", "telemetry-harvest.mjs")).href);
    telemetry = harvestMod.harvestSession(activeDir, {
      mainTranscript: typeof args.transcript === "string" ? args.transcript : null,
    });
  } catch { /* best effort: keep status resilient */ }

  process.stdout.write(JSON.stringify({
    success: true,
    session_id: sessionId || "root",
    state_dir: projectRoot,
    has_session: !!session,
    active: session?.active || false,
    current_phase: session?.current_phase || null,
    started_at: session?.started_at || null,
    reinforcement_count: session?.reinforcement_count || 0,
    failure_count: session?.failure_count || 0,
    feature_slug: session?.feature_slug || null,
    tools_used: tracking?.tool_count || 0,
    files_modified: tracking?.files_modified?.length || 0,
    active_subagents: (subagents?.agents || []).filter(a => a.status === "running").length,
    total_subagents: (subagents?.agents || []).length,
    metrics,
    telemetry,
  }));
}

// --- Main ---
const args = parseArgs(process.argv.slice(2));
const command = args._[0];

switch (command) {
  case "read":    cmdRead(args); break;
  case "write":   cmdWrite(args); break;
  case "list":    cmdList(args); break;
  case "clear":   cmdClear(args); break;
  case "status":  cmdStatus(args); break;
  default:
    process.stdout.write(JSON.stringify({
      success: false,
      error: `Unknown command: ${command}`,
      usage: "state-bridge.cjs read|write|list|clear|status [--session-id ID] [--cwd DIR] [--phase PHASE] [--active true|false]",
    }));
}
