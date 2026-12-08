#!/usr/bin/env node

/**
 * oh-my-beads Supervisor launcher (spec 2.2, 2.3, W4, W5, W9).
 *
 * Library (imported by hooks):
 *   preflight(bin, host?)  synchronous check: binary resolves and a login exists (2 s limit)
 *   startRun(opts)        allocate a run, write facts, spawn the detached wrapper
 *   gateCheck(opts)       the AskUserQuestion gate handshake (bounded wait, 2.3)
 *   runWrapper(n, tr, host?) the detached wrapper body; returns an exit code, never calls process.exit itself
 *   killRuns(cwd, S, reason, host?) kill running children, mark runs FAILED (session end, cancel)
 *
 * `host` is the optional core host (scripts/core/host.mjs). When given, its `env` is
 * the only env read, `now` replaces Date.now, `spawn`/`spawnSync` replace the real
 * ones, and `exit` replaces process.exit, so a pi shell can run the same wrapper under
 * its own cancellation and clock. Without a host every function behaves exactly as
 * before. Nothing here knows about pi.
 *
 * No exported function calls process.exit: the only exits are the ones a host is given
 * (`host.exit`, defaulting to exitProcess below) and the CLI block at the bottom.
 *
 * CLI:
 *   node supervisor-launch.mjs --run <n> [--transcript <path>]   detached wrapper (W9)
 *   node supervisor-launch.mjs --preflight [--bin <bin>]         print the pre-flight result as JSON
 *   node supervisor-launch.mjs --reserve --state-dir <S> [--cwd <dir>]
 *                                                                reserve the next report number (user-run supervise); prints {"n","report"} as JSON
 *
 * The wrapper spawns the `claude -p --agent oh-my-beads:supervisor ...` child, kills its
 * process group at supervisor.timeoutSec, maps the exit to a status and records it in
 * `<S>/supervisor.json` under a mkdir lock. The gate hook only reads that status.
 */

import { spawn, spawnSync } from "child_process";
import { randomUUID } from "crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync, copyFileSync, openSync, closeSync, accessSync, realpathSync, constants } from "fs";
import { join, dirname, basename, isAbsolute, delimiter } from "path";
import { fileURLToPath, pathToFileURL } from "url";
import { readJson, writeJsonAtomic, isRegularFile } from "./helpers.mjs";
import { getSupervisorConfig, loadConfig, getModelForRole } from "./config.mjs";
import { withLock, readAllReviews, readHealth } from "./review-state.mjs";
import { redactJsonlContent, redactString } from "./redact.mjs";
import { readOnlySet } from "./readonly-set.mjs";
import { auditFacts, renderDeterministicReport } from "./supervisor-audit.mjs";

const SELF = fileURLToPath(import.meta.url);
const SCRIPT_DIR = dirname(SELF);

// --- Host seams (scripts/core/host.mjs) ---
// Every default is the old behaviour, so a caller that passes no host is unchanged.
const envOf = (host) => host?.env ?? process.env;
const spawnOf = (host) => host?.spawn ?? spawn;
const spawnSyncOf = (host) => host?.spawnSync ?? spawnSync;
const nowOf = (host) => (typeof host?.now === "function" ? host.now() : Date.now());
/** Additive, like host.exit: a shell whose node lives elsewhere sets it; the CC shell never does. */
const execPathOf = (host) => host?.execPath ?? process.execPath;
/** The one real process.exit, kept out of the exported helpers so a host can replace it. */
const exitProcess = (code) => process.exit(code);
const exitOf = (host) => (typeof host?.exit === "function" ? host.exit : null);
/** P2-3: timestamps come from the host clock, never the ambient one. */
const isoOf = (host) => new Date(nowOf(host)).toISOString();

export const TERMINAL = readOnlySet(["COMPLETE", "PARTIAL", "FAILED", "TIMEOUT"]);
export const BRIEF_SENTENCE = "Report observations and open questions. Do not give a verdict, do not instruct Peers.";

// --- supervisor.json (W4) ---

export const supervisorPath = (S) => join(S, "supervisor.json");

export function readSupervisor(S) {
  const sup = readJson(supervisorPath(S));
  if (sup && Array.isArray(sup.runs)) return sup;
  return { next_n: 1, runs: [] };
}

/**
 * Read-modify-write supervisor.json under the lock. Returns { ok, value }.
 * RR-03: the file is written only when `fn` changed something. A stale wrapper that finds nothing to
 * do (its run is terminal, or its token no longer matches) must not write back what it read: that
 * would bring back a supervisor.json deleted and recreated since, with the old runs and next_n. The same holds
 * for a change made after the state dir was reset under the lock (the lock directory is gone).
 */
export function updateSupervisor(S, fn, host) {
  const lock = `${S}/supervisor.lock`;
  return withLock(lock, () => {
    const sup = readSupervisor(S);
    const before = JSON.stringify(sup);
    const value = fn(sup);
    // A lock directory removed under us means the state was reset (or the lock taken over): do not write the old view back.
    if (JSON.stringify(sup) !== before && existsSync(lock)) writeJsonAtomic(supervisorPath(S), sup, host);
    return value;
  }, { now: host?.now });
}

export const findRun = (sup, trigger) => sup.runs.find((r) => r.trigger === trigger) || null;

// --- Slug and paths ---

export function resolveSlug(cwd, S, host) {
  const env = envOf(host);
  const session = readJson(join(S, "session.json"));
  // PR-14: the slug becomes a path segment; accept only a plain name (no `/`, no `..`).
  const plain = (x) => /^[A-Za-z0-9._-]+$/.test(x) && x !== "." && x !== ".." && !x.includes("..");
  if (session?.feature_slug && plain(String(session.feature_slug))) return String(session.feature_slug);
  if (env.OMB_FEATURE && plain(env.OMB_FEATURE)) return env.OMB_FEATURE;
  const hist = join(cwd, ".oh-my-beads", "history");
  try {
    let best = null;
    for (const e of readdirSync(hist, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      const ctx = join(hist, e.name, "CONTEXT.md");
      if (!existsSync(ctx)) continue;
      const m = statSync(ctx).mtimeMs;
      if (!best || m > best.m) best = { m, name: e.name };
    }
    if (best) return best.name;
  } catch { /* none */ }
  return "unknown";
}

export const reportRel = (slug, n) => `.oh-my-beads/history/${slug}/supervisor-${n}.md`;

// --- Pre-flight (2.3 step 2) ---

function resolveBin(bin, host) {
  const ok = (p) => { try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; } };
  if (isAbsolute(bin) || bin.includes("/")) return ok(bin) ? bin : null;
  for (const dir of (envOf(host).PATH || "").split(delimiter)) {
    if (dir && ok(join(dir, bin))) return join(dir, bin);
  }
  return null;
}

/**
 * The pre-flight: the binary must resolve and `auth status` must succeed (or a token be set).
 * A probe that cannot run at all (ENOENT, EACCES, the 2 s timeout) is reported as such, not as
 * "not logged in": a pi shell needs to tell a broken probe from a logged-out user.
 * @param {string} bin
 * @param {object} [host] — `env` (PATH, the token vars) and `spawnSync` are the host's when given.
 * @returns {{ ok: boolean, test?: string, reason?: string, bin: string, resolved?: string }}
 */
export function preflight(bin, host) {
  const env = envOf(host);
  const resolved = resolveBin(bin, host);
  if (!resolved) return { ok: false, bin, reason: `binary not found: ${bin}` };
  for (const v of ["ANTHROPIC_API_KEY", "CLAUDE_CODE_OAUTH_TOKEN"]) {
    if (env[v]) return { ok: true, bin, resolved, test: `env:${v}` };
  }
  const r = spawnSyncOf(host)(resolved, ["auth", "status"], { timeout: 2000, stdio: "ignore" });
  // P2-4: CC reported a probe that could not run as "not logged in"; keep that wording
  // at the CC boundary and give the pi shell the distinct diagnostic.
  if (host?.kind === "pi" && r?.error) return { ok: false, bin, resolved, reason: `auth status probe failed: ${r.error.code || r.error.message}` };
  if (r.status === 0) return { ok: true, bin, resolved, test: "auth-status" };
  return { ok: false, bin, resolved, reason: "not logged in: `auth status` failed and neither ANTHROPIC_API_KEY nor CLAUDE_CODE_OAUTH_TOKEN is set" };
}

/** #11: an ok pre-flight is reused for this long (the probe can take 2 s inside a 5 s hook). */
export const PREFLIGHT_TTL_MS = 60_000;

/**
 * Cached ok pre-flight of supervisor.json for `bin`, or null. Failed probes are never cached.
 * The cache lives in the PERSISTED `supervisor.json` of the project's own state dir
 * (`~/.oh-my-beads/projects/{hash}/`), never in a module global: it survives a hook process
 * and is keyed to the one project whose state dir holds it, so two projects cannot cross-serve
 * each other's probe and a fresh process inherits nothing.
 * @param {object} sup — the parsed supervisor.json
 * @param {string} bin
 * @param {number} [now] — the host clock (host.now()); Date.now only when no host is given.
 */
export function cachedPreflight(sup, bin, now = Date.now()) {
  const c = sup.preflight;
  if (c && c.ok === true && c.bin === bin && Number.isFinite(c.at) && now - c.at >= 0 && now - c.at < PREFLIGHT_TTL_MS) return c;
  return null;
}

// --- Stub and report helpers (W5) ---

export function writeStub(cwd, rel, { n, trigger, slug, status, reason }) {
  const abs = join(cwd, rel);
  try {
    mkdirSync(dirname(abs), { recursive: true });
    writeFileSync(abs, [
      `Supervisor-Report: ${n}`,
      `Trigger: ${trigger}`,
      `Feature: ${slug}`,
      `Status: ${status}`,
      "P1-Count: 0",
      "P2-Count: 0",
      "P3-Count: 0",
      `Reason: ${reason}`,
      "",
    ].join("\n"));
  } catch { /* best effort */ }
}

export function classifyReport(cwd, rel, n) {
  let text = "";
  try { if (!isRegularFile(join(cwd, rel))) throw new Error("not a regular file"); text = readFileSync(join(cwd, rel), "utf8"); } catch { return { status: null, p1: null }; }
  const header = new RegExp(`^Supervisor-Report: ${n}\\s*$`, "m").test(text);
  if (!header) return { status: null, p1: null };
  const m = /^P1-Count:\s*(\d+)/m.exec(text);
  const p1 = m ? parseInt(m[1], 10) : 0;
  // A stub carries a Reason line and no END-OF-REPORT, so it never maps to COMPLETE.
  // PR-11: a short-budget run writes `Status: PARTIAL` and still ends with END-OF-REPORT.
  const partial = /^Status:\s*PARTIAL\b/m.test(text);
  return { status: text.includes("END-OF-REPORT") && !partial ? "COMPLETE" : "PARTIAL", p1 };
}

// --- Facts file (2.1 mechanism 2, 4.4) ---

const RISK_RANK = { R0: 0, R1: 1, R2: 2, R3: 3 };
const SEAT_MIN = { R0: [], R1: ["reviewer"], R2: ["reviewer"], R3: ["reviewer", "verifier", "security-reviewer"] };

/** Advisory facts of 4.4: computed, never denied. */
export function riskFacts(rec, skipMaxFiles) {
  const out = [];
  const risk = rec.risk, beadRisk = rec.bead_risk;
  if (risk == null || String(risk).trim() === "") {
    out.push("risk-missing");
  } else if (RISK_RANK[risk] === undefined) {
    out.push("risk-invalid");
  }
  if (RISK_RANK[risk] !== undefined && RISK_RANK[beadRisk] !== undefined && RISK_RANK[risk] < RISK_RANK[beadRisk]) {
    out.push("risk-below-bead-risk");
    const dr = String(rec.downgrade_reason || "").trim().toLowerCase();
    if (!dr || dr === "none") out.push("missing-downgrade-reason");
  }
  const min = SEAT_MIN[risk];
  if (min) {
    const missing = min.filter((s) => !(rec.seats || []).includes(s));
    if (missing.length) out.push(`seats-below-minimum:${missing.join("+")}`);
    if ((rec.seats || []).length > min.length && !String(rec.plan_reason || "").trim()) out.push("seats-beyond-minimum-no-reason");
  }
  if (risk === "R0" && (rec.seats || []).length === 0) {
    if (String(rec.plan_reason || "").trim().length < 20) out.push("r0-reason-shorter-than-20");
    const files = new Set();
    for (const r of rec.reservations || []) for (const p of r.paths || []) files.add(p);
    if (files.size > skipMaxFiles) out.push("r0-skip-over-max-files");
  }
  return out;
}

export function buildFacts(S, n, trigger, slug, host) {
  const skipMax = loadConfig(host).review.skipMaxFiles;
  const beads = readAllReviews(S).map((rec) => ({
    bead: rec.bead, status: rec.status, phase: rec.phase ?? null, round: rec.round, bead_risk: rec.bead_risk, risk: rec.risk,
    seats: rec.seats, seats_returned: rec.seats_returned, plan_reason: rec.plan_reason,
    downgrade_reason: rec.downgrade_reason, candidate: rec.candidate, decision: rec.decision,
    review_voided: rec.review_voided, void: rec.void, ignored: rec.ignored, ap: rec.ap,
    facts: (rec.facts || []).map((f) => f.fact), risk_facts: riskFacts(rec, skipMax),
  }));
  const ap_totals = {};
  for (const b of beads) for (const id of b.ap || []) ap_totals[id] = (ap_totals[id] || 0) + 1;
  const tracking = readJson(join(S, "subagent-tracking.json"));
  const handback_anomalies = [];
  if (tracking && typeof tracking === "object") {
    if (tracking.handbacks && typeof tracking.handbacks === "object") {
      for (const [key, hb] of Object.entries(tracking.handbacks)) {
        if (hb && (hb.state === "blocked" || hb.state === "pending-correction" || (Array.isArray(hb.problems) && hb.problems.length > 0))) {
          handback_anomalies.push({ key, role: hb.role, state: hb.state, bead: hb.bead || null, problems: hb.problems || [] });
        }
      }
    }
    for (const a of Array.isArray(tracking.agents) ? tracking.agents : []) {
      if (a && (a.handback_missing === true || a.status === "blocked")) {
        handback_anomalies.push({ agent_id: a.id, role: a.role, state: a.handback_missing ? "missing-handback" : a.status });
      }
    }
  }
  return {
    n, trigger, feature: slug, generated_at: isoOf(host),
    hook_health: readHealth(S), ap_totals, beads,
    ...(handback_anomalies.length ? { handback_anomalies } : {}),
  };
}

function transcriptPaths(S, mainTranscript) {
  const paths = [];
  if (mainTranscript) paths.push(mainTranscript);
  const tracking = readJson(join(S, "subagent-tracking.json"));
  for (const a of tracking?.agents || []) if (a.transcript_path) paths.push(a.transcript_path);
  return [...new Set(paths)];
}

export const transcriptsDir = (S, n) => join(S, "supervisor", String(n), "transcripts");

/**
 * #10: `--add-dir` takes directories, so copy the run's transcripts (`.jsonl` files only) into
 * `<S>/supervisor/<n>/transcripts/` and give the Supervisor that directory alone.
 * @returns {string[]} the copied paths (missing or unreadable sources are skipped)
 */
export function copyTranscripts(S, n, sources, host) {
  const dir = transcriptsDir(S, n);
  const out = [];
  const env = envOf(host);
  const captureContent = env.OMB_TELEMETRY_CAPTURE_CONTENT === "1" || loadConfig(host).telemetry.captureContent === true;
  sources.forEach((src, i) => {
    try {
      if (!String(src).endsWith(".jsonl") || !statSync(src).isFile()) return;
      mkdirSync(dir, { recursive: true });
      const dest = join(dir, `${i}-${basename(src)}`);
      if (captureContent) {
        copyFileSync(src, dest);
      } else {
        const raw = readFileSync(src, "utf8");
        writeFileSync(dest, redactJsonlContent(raw), "utf8");
      }
      out.push(dest);
    } catch { /* gone or unreadable: the Supervisor lists it under Unchecked */ }
  });
  return out;
}

export function buildBrief({ cwd, S, n, trigger, slug, transcripts }) {
  const report = join(cwd, reportRel(slug, n));
  return [
    "You are the Supervisor. Observe the Mr.Beads session and write one report.",
    `Report path: ${report}`,
    `Trigger: ${trigger}`,
    `State dir: ${S}`,
    `Facts file: ${join(S, "supervisor", `${n}.facts.json`)}`,
    `Transcripts (grep them for the facts-file keys, do not read them whole): ${transcripts.join(", ") || "none"}`,
    BRIEF_SENTENCE,
  ].join("\n");
}

/** W9 argv (without the binary). */
/**
 * E2E-4 P2-1: the Supervisor ran `git -C <project dir> diff --stat` (and log, status) and was denied, so every gate report ended PARTIAL.
 * The same three exact commands with `-C <this one directory>` are allowed; any other `-C` path stays denied. A path with a character
 * that a shell would quote (space, quote, `$`, `*`) gets no rule: the exact text cannot be matched safely.
 */
export function gitCRules(dir) {
  if (typeof dir !== "string" || !/^\/[\w@%+=:,./-]+$/.test(dir) || dir.includes("..")) return [];
  return ["diff --stat", "log --oneline -n 30", "status --short"].map((c) => `Bash(git -C ${dir} ${c})`);
}

export function buildArgv({ brief, pluginRoot, transcriptsDir: tdir, S, model, maxBudgetUsd, projectDir, slug, n }) {
  const argv = ["-p", brief, "--agent", "oh-my-beads:supervisor", "--plugin-dir", pluginRoot];
  if (tdir) argv.push("--add-dir", tdir);
  const reportRule = slug && Number.isInteger(n) && n > 0
    ? `Edit(${reportRel(slug, n)})`
    : "Edit(.oh-my-beads/history/*/supervisor-*.md)";
  argv.push("--add-dir", S,
    "--strict-mcp-config",
    "--permission-mode", "dontAsk", "--permission-prompts", "none",
    "--allowedTools", "Read", "Grep", "Glob",
    // BUG-1: Claude Code 2.1.332 does not let `Write(<glob>)` through under dontAsk; `Edit(<glob>)` covers the file-write tools for that glob only (live check: r2d-fix-report.md).
    reportRule,
    // PR-06: exact git commands only; `git diff|log --output=<path>` would write any file.
    "Bash(git diff --stat)", "Bash(git log --oneline -n 30)", "Bash(git status --short)", ...gitCRules(projectDir), "Bash(br list *)", "Bash(br show *)",
    "--disallowedTools", "Agent", "AskUserQuestion",
    "--model", model, "--max-turns", "25",
    "--no-session-persistence", "--max-budget-usd", String(maxBudgetUsd), "--output-format", "json");
  return argv;
}

function runEnv(n, slug, S, token, host) {
  return {
    ...envOf(host),
    OMB_SUPERVISOR_RUN: "1", OMB_AGENT_ROLE: "supervisor",
    OMB_SUPERVISOR_N: String(n), OMB_FEATURE: slug, OMB_STATE_DIR: S, OMB_RUN_TOKEN: token,
  };
}

// --- Start a run (hook side) ---

/**
 * Allocate a run for `trigger`, write the facts file and start the detached wrapper.
 * Pre-flight failure writes a FAILED stub and starts nothing.
 * @param {{cwd: string, S: string, trigger: string, transcript?: string, cfg?: object, host?: object}} opts
 *   `host` supplies env, clock, spawn and exit (see the header); without it nothing changes.
 * @returns {{ run: object, started: boolean } | null} null when the lock could not be taken
 */
export function startRun({ cwd, S, trigger, transcript, cfg, host }) {
  cfg = cfg || getSupervisorConfig(host);
  const mode = cfg.mode || "hybrid";
  const slug = resolveSlug(cwd, S, host);
  const now = isoOf(host);

  // OPT-05: For round-* triggers when mode !== "always", run buildFacts() + deterministic
  // rule-engine BEFORE preflight() so clean rounds complete at $0 without claude CLI auth.
  const isRound = typeof trigger === "string" && trigger.startsWith("round-");
  let escalated = null;
  if (isRound && mode !== "always") {
    const previewFacts = buildFacts(S, 0, trigger, slug, host);
    const audit = auditFacts(previewFacts);
    if (audit.clean || !audit.escalate || mode === "deterministic") {
      const res = updateSupervisor(S, (sup) => {
        let n = sup.next_n || 1;
        while (existsSync(join(cwd, reportRel(slug, n)))) n++;
        sup.next_n = n + 1;
        const run = {
          n, token: randomUUID(), trigger, status: "RUNNING", engine: "deterministic",
          pid: 0, started_at: now, ended_at: null, denials: 0,
          report: reportRel(slug, n), p1: audit.p1Count,
        };
        sup.runs.push(run);
        return run;
      }, host);
      if (!res.ok) return null;
      const run = res.value;
      const facts = {
        ...previewFacts,
        n: run.n,
        ...(audit.findings.length ? { deterministic_findings: audit.findings } : {}),
      };
      try {
        mkdirSync(join(S, "supervisor"), { recursive: true });
        writeJsonAtomic(join(S, "supervisor", `${run.n}.facts.json`), facts, host);
        const reportAbs = join(cwd, run.report);
        mkdirSync(dirname(reportAbs), { recursive: true });
        writeFileSync(reportAbs, renderDeterministicReport({ n: run.n, trigger, feature: slug, audit, facts }));
        updateSupervisor(S, (sup) => {
          const r = sup.runs.find((x) => x.n === run.n);
          if (r) { r.status = "COMPLETE"; r.ended_at = now; }
        }, host);
        run.status = "COMPLETE";
        run.ended_at = now;
      } catch (err) {
        finishRun(cwd, S, run.n, { status: "FAILED", reason: `deterministic write error: ${err.message}`, slug, trigger, host });
      }
      return { run, started: false };
    }
    escalated = { previewFacts, audit };
  }

  const cached = cachedPreflight(readSupervisor(S), cfg.bin, nowOf(host));
  const pf = cached ? { ok: true, bin: cfg.bin, test: cached.test } : preflight(cfg.bin, host);
  const res = updateSupervisor(S, (sup) => {
    if (pf.ok && !cached) sup.preflight = { ok: true, bin: cfg.bin, test: pf.test, at: nowOf(host) };
    let n = sup.next_n || 1;
    // A user-run /oh-my-beads:supervise report may already hold this number: never overwrite it.
    while (existsSync(join(cwd, reportRel(slug, n)))) n++;
    sup.next_n = n + 1;
    const run = {
      n, token: randomUUID(), trigger, status: pf.ok ? "running" : "FAILED",
      ...(pf.ok ? { engine: "llm" } : {}),
      pid: 0, started_at: now,
      ended_at: pf.ok ? null : now, denials: 0, report: reportRel(slug, n), p1: pf.ok ? null : 0,
    };
    if (!pf.ok) run.reason = `preflight: ${pf.reason}`;
    sup.runs.push(run);
    return run;
  }, host);
  if (!res.ok) return null;
  const run = res.value;
  const facts = escalated
    ? { ...escalated.previewFacts, n: run.n, deterministic_findings: escalated.audit.findings }
    : buildFacts(S, run.n, trigger, slug, host);
  if (!pf.ok) {
    if (escalated) {
      try {
        mkdirSync(join(S, "supervisor"), { recursive: true });
        writeJsonAtomic(join(S, "supervisor", `${run.n}.facts.json`), facts, host);
      } catch { /* best effort */ }
    }
    writeStub(cwd, run.report, { n: run.n, trigger, slug, status: "FAILED", reason: run.reason });
    return { run, started: false };
  }
  try {
    mkdirSync(join(S, "supervisor"), { recursive: true });
    writeJsonAtomic(join(S, "supervisor", `${run.n}.facts.json`), facts, host);
    const args = [SELF, "--run", String(run.n)];
    if (transcript) args.push("--transcript", transcript);
    const child = spawnOf(host)(execPathOf(host), args, {
      detached: true, stdio: "ignore", cwd, env: runEnv(run.n, slug, S, run.token, host),
    });
    if (child?.pid) {
      run.wrapper_pid = child.pid;
      const recRes = updateSupervisor(S, (s) => {
        const r = s.runs.find((x) => x.n === run.n);
        if (!r || TERMINAL.has(r.status) || r.token !== run.token) return false;
        r.wrapper_pid = child.pid;
        return true;
      }, host);
      if (recRes.ok && recRes.value === false) {
        const kill = typeof host?.kill === "function" ? host.kill : process.kill;
        try { kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } }
        child.unref();
        return { run, started: false };
      }
    }
    child.unref();
  } catch (err) {
    finishRun(cwd, S, run.n, { status: "FAILED", reason: `launch error: ${err.message}`, slug, trigger, host });
    run.status = "FAILED";
    run.reason = `launch error: ${err.message}`;
    return { run, started: false };
  }
  return { run, started: true };
}

/**
 * Terminal state for a still-running run. Returns false when it was already terminal.
 * RR-03: a wrapper passes its run `token`; a stale wrapper whose supervisor.json was deleted and
 * recreated (same number n, new token) must not end the new run.
 */
function finishRun(cwd, S, n, { status, reason, slug, trigger, p1, token, host }) {
  const res = updateSupervisor(S, (sup) => {
    const run = sup.runs.find((r) => r.n === n);
    if (!run || TERMINAL.has(run.status) || (token && run.token !== token)) return false;
    run.status = status;
    run.ended_at = isoOf(host);
    run.p1 = p1 ?? 0;
    if (reason) run.reason = reason;
    return run;
  }, host);
  const run = res.ok ? res.value : null;
  if (run && (status === "FAILED" || status === "TIMEOUT")) {
    // Never clobber an existing valid COMPLETE/PARTIAL report with a P1-Count: 0 stub.
    const existing = classifyReport(cwd, run.report, n);
    if (!existing.status) {
      writeStub(cwd, run.report, { n, trigger: trigger || run.trigger, slug: slug || "unknown", status, reason });
    }
  }
  return !!run;
}

/** Command line of `pid`: /proc (Linux), else `ps -o command=`. null when neither can be read. */
export function childCommand(pid, procRoot = "/proc", host) {
  try {
    const c = readFileSync(`${procRoot}/${pid}/cmdline`, "utf8").replace(/\0/g, " ").trim();
    if (c) return c;
  } catch { /* no /proc: try ps */ }
  const r = spawnSyncOf(host)("ps", ["-o", "command=", "-p", String(pid)], { encoding: "utf8", timeout: 2000 });
  const c = r.status === 0 && typeof r.stdout === "string" ? r.stdout.trim() : "";
  return c || null;
}

/** #9: true only when `pid` is a Supervisor child (`... --agent oh-my-beads:supervisor ...`), never a reused pid. */
export function isSupervisorChild(pid, procRoot, host) {
  const c = childCommand(pid, procRoot, host);
  return !!c && c.includes("--agent oh-my-beads:supervisor");
}

/** True only when `pid` is a Supervisor launcher wrapper (`... supervisor-launch.mjs --run ...`). */
export function isSupervisorWrapper(pid, procRoot, host) {
  const c = childCommand(pid, procRoot, host);
  return !!c && c.includes("supervisor-launch.mjs") && c.includes("--run");
}

/** Kill the process group (then the pid) of a run's child and wrapper. Returns true when a signal was delivered. */
function killChild(S, run, host) {
  const kill = typeof host?.kill === "function" ? host.kill : process.kill;
  let signaled = false;
  let pid = run.pid;
  if (!pid) {
    try { pid = parseInt(readFileSync(join(S, "supervisor", `${run.n}.pid`), "utf8"), 10); } catch { /* none */ }
  }
  if (pid > 0 && isSupervisorChild(pid, undefined, host)) {
    for (const target of [-pid, pid]) {
      try { kill(target, "SIGKILL"); signaled = true; break; } catch { /* not alive */ }
    }
  }
  const wpid = run.wrapper_pid;
  if (wpid > 0 && wpid !== pid && isSupervisorWrapper(wpid, undefined, host)) {
    for (const target of [-wpid, wpid]) {
      try { kill(target, "SIGKILL"); signaled = true; break; } catch { /* not alive */ }
    }
  }
  return signaled;
}

/** Kill every running child of the session and mark its run FAILED (session end, cancel). */
export function killRuns(cwd, S, reason, host) {
  let killed = 0;
  for (const run of readSupervisor(S).runs) {
    if (TERMINAL.has(run.status) || run.status === "MANUAL") continue;
    if (killChild(S, run, host)) killed++;
    finishRun(cwd, S, run.n, { status: "FAILED", reason, slug: resolveSlug(cwd, S, host), trigger: run.trigger, host });
  }
  return killed;
}

// --- Gate handshake (2.3) ---

const GATE_RE = /^GATE ([123])(?:[ \t]+(?:[Pp]hase[ \t]+([A-Za-z0-9_-]+)|(\d+[A-Za-z0-9_-]*|[A-Za-z](?:[-_]?\d+)?))(?=$|[\s*_:—–-]))?\b/;
const GATE_WAIT_GRACE_MS = 5000;

/** Question text of an AskUserQuestion tool_input (shape unverified, U3). */
export function questionText(toolInput) {
  if (!toolInput || typeof toolInput !== "object") return "";
  const q0 = Array.isArray(toolInput.questions) ? toolInput.questions[0] : null;
  if (q0 && typeof q0.question === "string") return q0.question;
  if (typeof toolInput.question === "string") return toolInput.question;
  for (const v of Object.values(toolInput)) if (typeof v === "string") return v;
  return "";
}

/** Every string in the tool input, once each (later questions and options included). */
function fullQuestionText(toolInput) {
  const out = [];
  const walk = (v) => {
    if (typeof v === "string") out.push(v);
    else if (Array.isArray(v)) v.forEach(walk);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(toolInput);
  return out.join("\n");
}

export function parseGate(text) {
  const first = String(text).split("\n")[0].replace(/^\s*(?:#+\s*)?(?:\*+\s*)?/, "");
  const m = GATE_RE.exec(first);
  if (!m) return null;
  const N = m[1];
  const k = m[2] ? `phase-${m[2].toLowerCase()}` : (m[3] || "1").toLowerCase();
  return { N, k, g: `${N}-${k}`, key: `gate-${N}-${k}` };
}

/**
 * @returns {{ allow: true } | { allow: false, reason: string }}  reason is the W7 text
 */
export function gateCheck({ cwd, S, toolInput, transcript, cfg, host }) {
  cfg = cfg || getSupervisorConfig(host);
  const gate = parseGate(questionText(toolInput));
  if (!gate || !cfg.at.includes("gate")) return { allow: true };
  const retry = (run) => ({
    allow: false,
    reason: `GATE-SUPERVISOR: run ${run.n} started for gate-${gate.g}; retry in 20s (timeout in ${cfg.timeoutSec}s)`,
  });

  let sup = readSupervisor(S);
  let run = findRun(sup, gate.key);
  if (!run) {
    const started = startRun({ cwd, S, trigger: gate.key, transcript, cfg, host });
    if (!started) return { allow: true }; // lock failure: never strand the gate
    if (!started.started) return { allow: true }; // pre-flight or launch failed: FAILED stub, allow at once
    run = started.run;
    updateSupervisor(S, (s) => { const r = s.runs.find((x) => x.n === run.n); if (r) r.denials = 1; }, host);
    return retry(run);
  }
  if (run.status === "FAILED" && (String(run.reason || "").startsWith("preflight:") || String(run.reason || "").startsWith("launch error:"))) {
    return { allow: true };
  }

  if (!TERMINAL.has(run.status)) {
    // #8: the cap is elapsed time since started_at (timeoutSec plus a grace so the wrapper's own kill wins),
    // not a denial count. An unreadable started_at counts as elapsed: never strand the gate.
    const startedMs = Date.parse(run.started_at);
    if (!(nowOf(host) - startedMs < cfg.timeoutSec * 1000 + GATE_WAIT_GRACE_MS)) {
      killChild(S, run, host);
      const cls = classifyReport(cwd, run.report, run.n);
      if (cls.status === "COMPLETE" || cls.status === "PARTIAL") {
        finishRun(cwd, S, run.n, {
          status: cls.status,
          reason: cls.status === "PARTIAL" ? `gate wait cap of ${cfg.timeoutSec}s elapsed` : undefined,
          slug: resolveSlug(cwd, S, host),
          trigger: run.trigger,
          p1: cls.p1,
          host,
        });
      } else {
        finishRun(cwd, S, run.n, { status: "TIMEOUT", reason: `gate wait cap of ${cfg.timeoutSec}s elapsed`, slug: resolveSlug(cwd, S, host), trigger: run.trigger, host });
      }
    } else {
      updateSupervisor(S, (s) => { const r = s.runs.find((x) => x.n === run.n); if (r) r.denials = (r.denials || 0) + 1; }, host);
      return retry(run);
    }
    sup = readSupervisor(S);
    run = sup.runs.find((r) => r.n === run.n) || run;
  }

  // Terminal: the question must name the report and answer every unanswered P1 (including manual /supervise reports).
  const text = fullQuestionText(toolInput);
  if (!text.includes(`supervisor-${run.n}.md`)) {
    return { allow: false, reason: `GATE-SUPERVISOR: question must include supervisor-${run.n}.md` };
  }
  const pending = [];
  for (const r of sup.runs) {
    if (r.answered) continue;
    if (TERMINAL.has(r.status) && (r.p1 || 0) > 0) {
      pending.push({ n: r.n, p1: r.p1 });
    } else if (r.status === "MANUAL") {
      const cls = classifyReport(cwd, r.report, r.n);
      if (cls.status && (cls.p1 || 0) > 0) pending.push({ n: r.n, p1: cls.p1 });
    }
  }
  if (pending.length > 0) {
    const idx = text.indexOf("SUPERVISOR-P1-RESPONSE:");
    if (idx < 0) return { allow: false, reason: "GATE-SUPERVISOR: P1 response missing" };
    const byReport = new Map();
    for (const m of text.slice(idx).matchAll(/\bS(\d+)-F(\d+):\s*(?:ACT|REJECT|ESCALATE)\s*-\s*\S/g)) {
      const rn = parseInt(m[1], 10);
      if (!byReport.has(rn)) byReport.set(rn, new Set());
      byReport.get(rn).add(m[2]);
    }
    for (const p of pending) {
      if ((byReport.get(p.n)?.size || 0) < p.p1) {
        return { allow: false, reason: "GATE-SUPERVISOR: P1 response missing" };
      }
    }
    updateSupervisor(S, (s) => {
      for (const r of s.runs) {
        const p = pending.find((x) => x.n === r.n);
        if (p) { r.answered = true; r.p1 = p.p1; }
      }
    }, host);
  }
  return { allow: true };
}

// --- Report number reservation (--reserve, user-run /oh-my-beads:supervise) ---

/**
 * #5: take the next report number under the supervisor.json lock. A number is handed out once:
 * next_n moves past it before the lock is released, and a number whose report file exists is skipped.
 * Appends a MANUAL run entry so gateCheck() enforces any P1 findings written by user-run /oh-my-beads:supervise.
 * @returns {{ n: number, report: string } | null} null when the lock could not be taken
 */
export function reserveNumber(cwd, S, host) {
  const slug = resolveSlug(cwd, S, host);
  // The lock waits only ~100 ms; several user-run skills may race, so retry before giving up.
  for (let i = 0; i < 30; i++) {
    const res = updateSupervisor(S, (sup) => {
      let n = sup.next_n || 1;
      while (existsSync(join(cwd, reportRel(slug, n)))) n++;
      sup.next_n = n + 1;
      sup.runs.push({
        n,
        trigger: "manual",
        status: "MANUAL",
        pid: 0,
        started_at: isoOf(host),
        ended_at: null,
        denials: 0,
        report: reportRel(slug, n),
        p1: null,
      });
      return n;
    }, host);
    if (res.ok) return { n: res.value, report: reportRel(slug, res.value) };
  }
  return null;
}

// --- Wrapper (--run <n>) ---

function argValue(argv, flag) {
  const i = argv.indexOf(flag);
  return i >= 0 && i + 1 < argv.length ? argv[i + 1] : null;
}

/**
 * The detached wrapper (`--run <n>`): spawn the Supervisor child, kill its group at
 * `cfg.timeoutSec`, map the exit to a status. Exported so a test or a pi shell can drive
 * it with its own host.
 *
 * Returns the status synchronously when the run ends before the child starts, or a
 * promise of the status for the child. It never calls process.exit itself (review P1-3):
 * a host that passes `exit` is called too, otherwise the caller decides — the CLI block
 * below is the only place in this module that exits.
 */
const LOG_HINT_RE = /unrecognized_model|no kiro-go|ECONNREFUSED|not logged in|authentication|model not found|Error:|ERR_|401|403/i;

function extractLogHint(logPath) {
  try {
    const raw = readFileSync(logPath, "utf8").slice(0, 8192);
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed || !LOG_HINT_RE.test(trimmed)) continue;
      const clean = redactString(trimmed.replace(/\s+/g, " "));
      return clean.length > 160 ? `${clean.slice(0, 157)}...` : clean;
    }
  } catch { /* unreadable or empty */ }
  return "";
}

export function runWrapper(n, transcript, host = {}) {
  const env = envOf(host);
  const exit = exitOf(host);
  const cwd = host.projectDir ?? process.cwd();
  const S = env.OMB_STATE_DIR;
  const slug = env.OMB_FEATURE || "unknown";
  // Settle exactly once, after the timeout/exit/error cleanup.
  let settle;
  const settled = new Promise((resolve) => { settle = resolve; });
  const done = (code) => {
    if (exit) { try { exit(code); } catch { /* a fake exit must not break the wrapper */ } }
    settle(code);
    return code;
  };
  if (!S) return done(1);
  const cfg = getSupervisorConfig(host);
  const token = env.OMB_RUN_TOKEN || null;
  const isCancelled = () => {
    const cur = readSupervisor(S).runs.find((r) => r.n === n);
    return !cur || TERMINAL.has(cur.status) || (token && cur.token !== token);
  };
  const run = readSupervisor(S).runs.find((r) => r.n === n);
  if (!run || TERMINAL.has(run.status) || (token && run.token !== token)) return done(0);

  const pluginRoot = env.CLAUDE_PLUGIN_ROOT || dirname(SCRIPT_DIR);
  const copied = copyTranscripts(S, n, transcriptPaths(S, transcript), host);
  const brief = buildBrief({ cwd, S, n, trigger: run.trigger, slug, transcripts: copied });
  const argv = buildArgv({
    brief, pluginRoot, transcriptsDir: copied.length ? transcriptsDir(S, n) : null, S, model: getModelForRole("supervisor", host), maxBudgetUsd: cfg.maxBudgetUsd, projectDir: cwd, slug, n,
  });
  // Re-check cancellation right before opening the log and spawning `claude -p`.
  if (isCancelled()) return done(0);
  mkdirSync(join(S, "supervisor"), { recursive: true });
  const logPath = join(S, "supervisor", `${n}.log`);
  const logFd = openSync(logPath, "a");
  let finished = false;
  let timer = null;
  let timedOut = false;

  const conclude = (code, signal) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    try { closeSync(logFd); } catch { /* ignore */ }
    if (!isCancelled()) {
      const cls = classifyReport(cwd, run.report, n);
      if (cls.status === "COMPLETE") {
        finishRun(cwd, S, n, { token, status: "COMPLETE", slug, trigger: run.trigger, p1: cls.p1, host });
      } else if (cls.status === "PARTIAL") {
        // Check PARTIAL before timedOut so a valid partial report (with P1s) is never overwritten by a TIMEOUT stub.
        finishRun(cwd, S, n, {
          token,
          status: "PARTIAL",
          reason: timedOut ? `partial report before ${cfg.timeoutSec}s timeout` : undefined,
          slug,
          trigger: run.trigger,
          p1: cls.p1,
          host,
        });
      } else if (timedOut) {
        const hint = extractLogHint(logPath);
        finishRun(cwd, S, n, {
          token,
          status: "TIMEOUT",
          reason: `no complete report after ${cfg.timeoutSec}s${hint ? ` (log: ${hint})` : ""}`,
          slug,
          trigger: run.trigger,
          host,
        });
      } else {
        const hint = extractLogHint(logPath);
        finishRun(cwd, S, n, {
          token,
          status: "FAILED",
          reason: `child exited early (code ${code}, signal ${signal})${hint ? ` (log: ${hint})` : ""}`,
          slug,
          trigger: run.trigger,
          host,
        });
      }
    }
    done(0);
  };

  let child;
  try {
    child = spawnOf(host)(cfg.bin, argv, { detached: true, stdio: ["ignore", logFd, logFd], env, cwd });
  } catch (err) {
    try { closeSync(logFd); } catch { /* ignore */ }
    finishRun(cwd, S, n, { token, status: "FAILED", reason: `spawn error: ${err.message}`, slug, trigger: run.trigger, host });
    return done(0);
  }
  child.on("error", (err) => {
    if (finished) return;
    finished = true;
    clearTimeout(timer);
    finishRun(cwd, S, n, { token, status: "FAILED", reason: `spawn error: ${err.message}`, slug, trigger: run.trigger, host });
    try { closeSync(logFd); } catch { /* ignore */ }
    done(0);
  });
  if (child.pid) {
    // A stale or cancelled wrapper (its supervisor.json was deleted/recreated or marked terminal) must not
    // leave an orphaned child running or overwrite a new run's pid file.
    const mine = updateSupervisor(S, (s) => {
      const r = s.runs.find((x) => x.n === n);
      if (r && !TERMINAL.has(r.status) && (!token || r.token === token)) { r.pid = child.pid; return true; }
      return false;
    }, host);
    if (mine.ok && !mine.value) {
      const kill = typeof host.kill === "function" ? host.kill : process.kill;
      try { kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } }
      try { closeSync(logFd); } catch { /* ignore */ }
      finished = true;
      return done(0);
    }
    if (!mine.ok || mine.value) { try { writeFileSync(join(S, "supervisor", `${n}.pid`), String(child.pid)); } catch { /* best effort */ } }
  }
  timer = setTimeout(() => {
    timedOut = true;
    const kill = typeof host.kill === "function" ? host.kill : process.kill;
    try { kill(-child.pid, "SIGKILL"); } catch { try { child.kill("SIGKILL"); } catch { /* gone */ } }
  }, cfg.timeoutSec * 1000);
  child.on("exit", (code, signal) => conclude(code, signal));
  return settled; // the run ends in `conclude`, which settles this promise
}

function isMain() {
  try { return !!process.argv[1] && pathToFileURL(realpathSync(process.argv[1])).href === pathToFileURL(realpathSync(SELF)).href; } catch { return false; }
}

if (isMain()) {
  const argv = process.argv.slice(2);
  if (argv.includes("--preflight")) {
    const cfg = getSupervisorConfig();
    const bin = argValue(argv, "--bin") || cfg.bin;
    process.stdout.write(JSON.stringify({ ...preflight(bin), at: cfg.at, mode: cfg.mode }) + "\n");
  } else if (argv.includes("--reserve")) {
    const S = argValue(argv, "--state-dir") || process.env.OMB_STATE_DIR;
    const r = S ? reserveNumber(argValue(argv, "--cwd") || process.cwd(), S) : null;
    if (!r) { process.stderr.write("reserve failed: need --state-dir <S> and the supervisor.json lock\n"); process.exit(1); }
    process.stdout.write(JSON.stringify(r) + "\n");
  } else if (argv.includes("--run")) {
    // P1-3: the CLI is the only place that exits, and only after consuming the status.
    const result = runWrapper(parseInt(argValue(argv, "--run"), 10), argValue(argv, "--transcript"));
    if (typeof result === "number") exitProcess(result);
    else if (result && typeof result.then === "function") result.then((code) => exitProcess(code));
  }
}
